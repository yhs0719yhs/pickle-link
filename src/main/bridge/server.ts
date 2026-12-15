import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { extractBearer, generateToken, hashToken, verifyToken } from '../security/token.js';
import { PathGuardError, isInside, resolveSafePath } from '../security/paths.js';
import { isSensitivePath } from '../security/sensitive.js';
import { hostnameFromUrl, isAllowedHost, isLoopbackHostname } from '../security/host.js';
import { assertWritableDirectory, openVerifiedRead, writeNewFileExclusive } from '../security/safe-io.js';
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  MAX_EXEC_TIMEOUT_MS,
  runCommand,
  type CommandRunner,
} from './exec.js';
import { ShellWorkerPool } from './shell-worker.js';
import { InputError, type InputHooks, type KeyboardRequest, type MouseRequest } from '../input/types.js';
import { describeDisplays } from '../input/geometry.js';
import type { AllowedRoot, ApprovalRequest, ExecMode, RequestLogEntry, ServerStats } from '../../shared/types.js';

export interface ScreenSourceInfo {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  displayId?: string;
}

export interface ScreenCaptureResult {
  png: Buffer;
  width: number;
  height: number;
  id: string;
  name: string;
}

/** Electron 메인 프로세스가 넘겨주는 화면 캡처 구현(desktopCapturer). */
export interface ScreenHooks {
  capture(options: { windowId?: string; displayId?: string; maxWidth?: number; maxHeight?: number }): Promise<ScreenCaptureResult>;
  list(): Promise<ScreenSourceInfo[]>;
}

export type ActivityKind = 'exec' | 'files' | 'screen' | 'info';

export interface BridgeServerOptions {
  host?: string;
  port?: number;
  roots?: string[];
  execMode?: ExecMode;
  deviceName?: string;
  version?: string;
  token?: string;
  publicUrl?: string;
  platform?: NodeJS.Platform;
  execTimeoutMs?: number;
  maxReadBytes?: number;
  maxWriteBytes?: number;
  maxRawWriteBytes?: number;
  approvalTimeoutMs?: number;
  /** 상주 셸 워커 사용 여부 (기본 true). false 면 v0.1 처럼 매번 새 프로세스. */
  persistentShell?: boolean;
  shellPoolSize?: number;
  /** 직접 만든 실행기를 주입 (테스트·대체 구현용) */
  runner?: CommandRunner;
  screenCaptureEnabled?: boolean;
  screen?: ScreenHooks;
  /** 원격 마우스·키보드 조작 허용 여부 (기본 꺼짐) */
  inputControlEnabled?: boolean;
  /** 실제 입력을 보내는 구현 (Windows) */
  input?: InputHooks;
  onLog?: (entry: RequestLogEntry) => void;
  onApprovalRequest?: (request: ApprovalRequest) => void;
  requestApproval?: (request: ApprovalRequest) => Promise<boolean>;
  onTokenRotated?: (token: string) => void;
  /** 피클이 실제 작업을 시작할 때 알림(다이나믹 아일랜드 물방울)용 */
  onActivity?: (activity: { kind: ActivityKind; detail: string }) => void;
}

interface Ctx {
  summary: string;
}

const DEFAULT_READ_BYTES = 2 * 1024 * 1024;
const DEFAULT_WRITE_BYTES = 8 * 1024 * 1024;
const DEFAULT_RAW_WRITE_BYTES = 512 * 1024 * 1024;
const MAX_LIST_ENTRIES = 1_000;
const MAX_INPUT_BODY_BYTES = 512 * 1024;
const SEARCH_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__', '.cache']);

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.7z': 'application/x-7z-compressed',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

export function mimeForFile(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}

export function rootIdFor(rootPath: string): string {
  return `r_${createHash('sha256').update(rootPath).digest('hex').slice(0, 10)}`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

function sendBinary(res: ServerResponse, status: number, body: Buffer, contentType: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', String(body.byteLength));
  res.end(body);
}

/** Content-Disposition 에 파일 이름을 안전하게 넣기 (RFC 5987). */
function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > limit) throw new PathGuardError('invalid_path', 'request body too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export class BridgeServer {
  private readonly host: string;
  private requestedPort: number;
  private roots: string[];
  private execMode: ExecMode;
  private token: string;
  private tokenHash: string;
  private tokenCreatedAt = Date.now();
  private readonly version: string;
  private readonly deviceName: string;
  private readonly platform: NodeJS.Platform;
  private readonly execTimeoutMs: number;
  private readonly maxReadBytes: number;
  private readonly maxWriteBytes: number;
  private readonly maxRawWriteBytes: number;
  private readonly approvalTimeoutMs: number;
  private readonly onLog?: (entry: RequestLogEntry) => void;
  private readonly onApprovalRequest?: (request: ApprovalRequest) => void;
  private readonly requestApprovalHook?: (request: ApprovalRequest) => Promise<boolean>;
  private readonly onTokenRotated?: (token: string) => void;
  private readonly onActivityHook?: (activity: { kind: ActivityKind; detail: string }) => void;
  private readonly screenHooks?: ScreenHooks;
  private readonly inputHooks?: InputHooks;
  private readonly runner: CommandRunner | null;
  private readonly ownsRunner: boolean;

  private screenCaptureEnabled: boolean;
  private inputControlEnabled: boolean;
  private deviceNameValue: string | null = null;
  private server: http.Server | null = null;
  private sockets = new Set<import('node:net').Socket>();
  private actualPort = 0;
  private startedAt = 0;
  private publicUrl = '';
  /** Host 헤더로 받아들일 이름 (루프백 + 우리 터널 도메인) */
  private readonly allowedHosts = new Set<string>();
  private pendingApprovals = new Map<string, { resolve: (v: boolean) => void; timer: NodeJS.Timeout }>();
  private statsValue: ServerStats = { total: 0, denied: 0, lastMs: 0, avgMs: 0 };
  private totalMs = 0;

  constructor(options: BridgeServerOptions = {}) {
    // v0.2.6: 항상 루프백에만 띄웁니다. `0.0.0.0` 같은 값이 들어와도 무시합니다 —
    // 그렇게 뜨면 같은 와이파이의 다른 기기가 터널 없이도 들어올 수 있습니다.
    this.host = isLoopbackHostname(String(options.host ?? '')) ? String(options.host) : '127.0.0.1';
    this.requestedPort = options.port ?? 4587;
    this.roots = [...(options.roots ?? [])];
    this.execMode = options.execMode ?? 'off';
    this.token = options.token ?? generateToken();
    this.tokenHash = hashToken(this.token);
    this.version = options.version ?? '0.2.0';
    this.deviceName = options.deviceName ?? os.hostname();
    this.platform = options.platform ?? process.platform;
    this.execTimeoutMs = options.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_READ_BYTES;
    this.maxWriteBytes = options.maxWriteBytes ?? DEFAULT_WRITE_BYTES;
    this.maxRawWriteBytes = options.maxRawWriteBytes ?? DEFAULT_RAW_WRITE_BYTES;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 120_000;
    this.onLog = options.onLog;
    this.onApprovalRequest = options.onApprovalRequest;
    this.requestApprovalHook = options.requestApproval;
    this.onTokenRotated = options.onTokenRotated;
    this.onActivityHook = options.onActivity;
    this.screenHooks = options.screen;
    this.screenCaptureEnabled = options.screenCaptureEnabled === true;
    this.inputHooks = options.input;
    this.inputControlEnabled = options.inputControlEnabled === true;
    this.publicUrl = options.publicUrl ?? '';
    if (options.runner) {
      this.runner = options.runner;
      this.ownsRunner = false;
    } else if (options.persistentShell === false) {
      this.runner = null;
      this.ownsRunner = false;
    } else {
      this.runner = new ShellWorkerPool({ size: options.shellPoolSize ?? 2, platform: this.platform });
      this.ownsRunner = true;
    }
  }

  get port(): number {
    return this.actualPort;
  }

  get localUrl(): string {
    return `http://${this.host}:${this.actualPort}`;
  }

  get currentToken(): string {
    return this.token;
  }

  get tokenAge(): number {
    return this.tokenCreatedAt;
  }

  get isRunning(): boolean {
    return this.server !== null;
  }

  get startedAtMs(): number {
    return this.startedAt;
  }

  get uptimeSeconds(): number {
    return this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0;
  }

  get stats(): ServerStats {
    return { ...this.statsValue };
  }

  /** 상주 셸 워커로 명령을 처리 중인지 */
  get persistentShell(): boolean {
    return this.runner?.kind === 'worker';
  }

  get screenCapture(): boolean {
    return this.screenCaptureEnabled;
  }

  get screenAvailable(): boolean {
    return this.screenHooks !== undefined;
  }

  get inputControl(): boolean {
    return this.inputControlEnabled;
  }

  get inputAvailable(): boolean {
    return this.inputHooks?.available === true;
  }

  get rootList(): AllowedRoot[] {
    return this.roots.map((p) => ({ id: rootIdFor(p), path: p, label: path.basename(p) || p }));
  }

  setPublicUrl(url: string): void {
    this.publicUrl = url;
    this.allowTunnelHost(url);
  }

  /**
   * 터널 주소의 호스트를 Host 허용 목록에 넣습니다 (v0.2.6).
   * 터널이 붙기 전에 미리 불러 두면 첫 요청부터 421 로 막히지 않습니다.
   */
  allowTunnelHost(url: string): void {
    const host = hostnameFromUrl(url);
    if (host) this.allowedHosts.add(host);
  }

  /** 지금 받아들일 Host 이름들 (테스트·안내용) */
  get allowedHostnames(): string[] {
    return [...this.allowedHosts];
  }

  /** 실제로 바인딩된 주소 (테스트·안내용, 예: 127.0.0.1) */
  get listeningAddress(): string {
    const address = this.server?.address();
    if (!address) return '';
    return typeof address === 'string' ? address : address.address;
  }

  setRoots(roots: string[]): void {
    this.roots = [...roots];
  }

  setExecMode(mode: ExecMode): void {
    this.execMode = mode;
  }

  setDeviceName(name: string): void {
    this.deviceNameValue = name;
  }

  setScreenCaptureEnabled(enabled: boolean): void {
    this.screenCaptureEnabled = enabled;
  }

  setInputControlEnabled(enabled: boolean): void {
    this.inputControlEnabled = enabled;
  }

  /** 원격 조작이 꺼지면 상주 PowerShell 도우미도 내려놓습니다. */
  dispose(): void {
    this.inputHooks?.dispose();
  }

  private get device(): string {
    return this.deviceNameValue ?? this.deviceName;
  }

  rotateToken(): string {
    this.token = generateToken();
    this.tokenHash = hashToken(this.token);
    this.tokenCreatedAt = Date.now();
    this.onTokenRotated?.(this.token);
    return this.token;
  }

  /** Invalidates the current token immediately; no token verifies afterwards. */
  revokeToken(): void {
    this.token = '';
    this.tokenHash = hashToken(`revoked:${randomUUID()}`);
    this.tokenCreatedAt = Date.now();
    this.onTokenRotated?.('');
  }

  async start(): Promise<{ port: number; host: string }> {
    if (this.server) return { port: this.actualPort, host: this.host };
    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    // cloudflared(quic/http2) 가 연결을 재사용할 수 있게 keep-alive 를 충분히 길게 둡니다.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 70_000;
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.server = server;

    const listen = (port: number) =>
      new Promise<number>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          const address = server.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, this.host);
      });

    try {
      this.actualPort = await listen(this.requestedPort);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' && this.requestedPort !== 0) {
        this.actualPort = await listen(0);
      } else {
        this.server = null;
        throw error;
      }
    }
    this.requestedPort = this.actualPort;
    this.startedAt = Date.now();
    return { port: this.actualPort, host: this.host };
  }

  async stop(): Promise<void> {
    for (const [, pending] of this.pendingApprovals) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    this.pendingApprovals.clear();
    if (this.ownsRunner) this.runner?.dispose?.();
    const server = this.server;
    if (!server) return;
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  respondApproval(id: string, approved: boolean): boolean {
    const pending = this.pendingApprovals.get(id);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingApprovals.delete(id);
    pending.resolve(approved);
    return true;
  }

  connectionInfoText(): string {
    const base = this.publicUrl || this.localUrl;
    const roots = this.rootList.map((r, i) => `  ${i + 1}. ${r.path}`).join('\n') || '  (없음)';
    const execLabel = this.execMode === 'off' ? '꺼짐(파일만)' : this.execMode === 'approve' ? '매번 승인' : '허용 폴더 자동 실행';
    const screenLabel = this.screenCaptureEnabled ? (this.screenHooks ? '허용' : '허용(이 환경에서 캡처 불가)') : '꺼짐';
    const inputLabel = this.inputControlEnabled ? (this.inputAvailable ? '허용(마우스·키보드)' : '허용(이 환경에서 조작 불가)') : '꺼짐';
    const lines = [
      'PickleLink 연결 정보',
      `기기: ${this.device}`,
      `주소(HTTPS): ${base}`,
      `토큰: ${this.token || '(차단됨 — 앱에서 재발급 필요)'}`,
      `허용 폴더:\n${roots}`,
      `명령 실행: ${execLabel}`,
      `화면 읽기: ${screenLabel}`,
      `화면 조작: ${inputLabel}`,
      '',
      '사용법 (Bearer 인증):',
      `  curl -H "Authorization: Bearer <토큰>" ${base}/api/info`,
      '  GET  /health                  상태 확인(인증 불필요)',
      '  GET  /api/info                기기/폴더/설정',
      '  GET  /api/files/list?path=    폴더 목록',
      '  GET  /api/files/read?path=    파일 읽기(utf8|base64)',
      '  GET  /api/files/read-raw?path= 파일 원본 바이너리 스트림',
      '  POST /api/files/write         파일 쓰기 {path, content, encoding?}',
      '  POST /api/files/write-raw?path= 파일 쓰기(본문 = 원본 바이트)',
      '  GET  /api/files/search?q=     이름/내용 검색',
      '  POST /api/exec                명령 실행 {command, cwd?}',
      '  GET  /api/screen              현재 화면 PNG (화면 읽기 허용 시)',
      '  GET  /api/screen/windows      창 목록',
      '  POST /api/input/mouse         마우스 조작 (화면 조작 허용 시)',
      '  POST /api/input/keyboard      키보드 입력 (화면 조작 허용 시)',
      '',
      '명령은 상주 셸 세션에서 실행되어 응답이 빠릅니다.',
      '모든 파일 작업은 허용 폴더 안에서만 동작하고, .ssh·브라우저 비밀번호 같은 민감 경로는 차단됩니다.',
    ];

    if (this.inputControlEnabled) {
      lines.push(
        '',
        '화면 조작 예시 — /api/screen PNG 의 (x, y) 픽셀을 그대로 쓰면 됩니다:',
        `  curl -X POST ${base}/api/input/mouse -H "Authorization: Bearer <토큰>" -H "Content-Type: application/json" \\\n    -d '{"action":"click","x":640,"y":360,"imageWidth":1280,"imageHeight":720}'`,
        `  curl -X POST ${base}/api/input/keyboard -H "Authorization: Bearer <토큰>" -H "Content-Type: application/json" \\\n    -d '{"action":"hotkey","keys":"ctrl+s"}'`,
        '  mouse action: move, click, doubleClick, down, up, drag, scroll / button: left, right, middle',
        '  keyboard action: type {text}, press {keys}, hotkey {keys} — 예: Enter, Tab, ctrl+c, alt+tab, win+r',
      );
    }

    return lines.join('\n');
  }

  private log(entry: Omit<RequestLogEntry, 'id'>): void {
    const full: RequestLogEntry = { id: randomUUID(), ...entry };
    this.statsValue.total += 1;
    if (!entry.ok) this.statsValue.denied += 1;
    this.totalMs += entry.ms;
    this.statsValue.lastMs = entry.ms;
    this.statsValue.avgMs = (this.totalMs / this.statsValue.total) | 0;
    this.onLog?.(full);
  }

  private activity(kind: ActivityKind, detail: string): void {
    if (!this.onActivityHook) return;
    try {
      this.onActivityHook({ kind, detail: detail.slice(0, 180) });
    } catch {
      /* 알림 실패가 요청을 막지 않게 */
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const ctx: Ctx = { summary: '' };
    const method = req.method ?? 'GET';
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${this.host}:${this.actualPort || 80}`);
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad_request' });
      return;
    }

    let status = 500;
    let ok = false;
    try {
      status = await this.route(req, res, url, ctx);
      ok = status >= 200 && status < 300;
    } catch (error) {
      status = this.errorStatus(error);
      const message = error instanceof Error ? error.message : 'internal error';
      const code = error instanceof PathGuardError || error instanceof InputError ? error.code : 'internal_error';
      if (!res.writableEnded) sendJson(res, status, { ok: false, error: code, message });
    } finally {
      this.log({
        time: Date.now(),
        method,
        path: url.pathname + (url.search ? `?${url.searchParams.toString()}` : ''),
        status,
        ok,
        ms: Date.now() - started,
        summary: ctx.summary,
      });
    }
  }

  private errorStatus(error: unknown): number {
    if (error instanceof InputError) {
      switch (error.code) {
        case 'bad_request':
        case 'bad_key':
          return 400;
        case 'input_disabled':
          return 403;
        case 'input_unavailable':
        case 'no_display':
          return 503;
        case 'input_timeout':
          return 504;
        default:
          return 500;
      }
    }
    if (error instanceof PathGuardError) {
      switch (error.code) {
        case 'sensitive':
        case 'outside_roots':
          return 403;
        case 'not_found':
          return 404;
        case 'no_roots':
          return 409;
        default:
          return 400;
      }
    }
    const errno = (error as NodeJS.ErrnoException | undefined)?.code;
    if (errno === 'ENOENT') return 404;
    if (errno === 'EACCES' || errno === 'EPERM') return 403;
    if (errno === 'EISDIR') return 400;
    return 500;
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const token = extractBearer(req.headers.authorization);
    return token !== null && verifyToken(token, this.tokenHash);
  }

  /**
   * Host 헤더 검사로 DNS 리바인딩을 막습니다 (v0.2.6).
   * 토큰은 Authorization 헤더로만 받습니다 — 쿼리(`?token=`)로 받으면
   * Cloudflare 액세스 로그·브라우저 기록·프록시 로그에 그대로 남습니다.
   */
  private hostAllowed(req: IncomingMessage): boolean {
    return isAllowedHost(req.headers.host, this.allowedHosts);
  }

  private async route(req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    const route = url.pathname.replace(/\/+$/, '') || '/';

    // v0.2.6: 우리가 모르는 Host 로 들어온 요청은 인증 전에 거절합니다(DNS 리바인딩 방지).
    if (!this.hostAllowed(req)) {
      ctx.summary = `허용되지 않은 Host: ${String(req.headers.host ?? '')}`.slice(0, 180);
      sendJson(res, 421, {
        ok: false,
        error: 'bad_host',
        message: '이 주소(Host)로는 연결할 수 없습니다. 127.0.0.1 또는 PickleLink 터널 주소로 호출하세요.',
      });
      return 421;
    }


    if (route === '/health') {
      ctx.summary = '상태 확인';
      sendJson(res, 200, {
        ok: true,
        app: 'PickleLink',
        version: this.version,
        uptimeSeconds: this.uptimeSeconds,
        time: new Date().toISOString(),
      });
      return 200;
    }

    if (!route.startsWith('/api/')) {
      ctx.summary = '알 수 없는 경로';
      sendJson(res, 404, { ok: false, error: 'not_found', message: 'PickleLink bridge — see /api/help' });
      return 404;
    }

    if (!this.isAuthorized(req)) {
      ctx.summary = '인증 실패';
      res.setHeader('WWW-Authenticate', 'Bearer');
      sendJson(res, 401, { ok: false, error: 'unauthorized', message: '유효한 Bearer 토큰이 필요합니다.' });
      return 401;
    }

    switch (`${req.method} ${route}`) {
      case 'GET /api/help':
        ctx.summary = 'API 안내';
        sendJson(res, 200, this.helpPayload());
        return 200;
      case 'GET /api/info':
        ctx.summary = '기기 정보';
        sendJson(res, 200, this.infoPayload());
        return 200;
      case 'GET /api/files/list':
        return this.handleList(res, url, ctx);
      case 'GET /api/files/read':
        return this.handleRead(res, url, ctx);
      case 'GET /api/files/read-raw':
        return this.handleReadRaw(res, url, ctx);
      case 'POST /api/files/write':
        return this.handleWrite(req, res, ctx);
      case 'POST /api/files/write-raw':
        return this.handleWriteRaw(req, res, url, ctx);
      case 'GET /api/files/search':
        return this.handleSearch(res, url, ctx);
      case 'POST /api/exec':
        return this.handleExec(req, res, url, ctx);
      case 'GET /api/screen':
        return this.handleScreen(res, url, ctx);
      case 'GET /api/screen/windows':
        return this.handleScreenWindows(res, ctx);
      case 'POST /api/input/mouse':
        return this.handleMouseInput(req, res, ctx);
      case 'POST /api/input/keyboard':
        return this.handleKeyboardInput(req, res, ctx);
      case 'GET /api/input/displays':
        return this.handleInputDisplays(res, ctx);
      default:
        ctx.summary = '지원하지 않는 요청';
        sendJson(res, 404, { ok: false, error: 'not_found', message: `${req.method} ${route} 없음` });
        return 404;
    }
  }

  private resolveRootParam(raw: string | null | undefined): string | undefined {
    if (!raw) return undefined;
    const byId = this.rootList.find((r) => r.id === raw);
    if (byId) return byId.path;
    const match = this.roots.find((r) => r === raw || isInside(r, raw, this.platform));
    if (match) return match;
    throw new PathGuardError('outside_roots', 'root is not one of the allowed folders');
  }

  private pickRoot(url: URL): string | undefined {
    return this.resolveRootParam(url.searchParams.get('root'));
  }

  private statOrThrow(target: string): fs.Stats {
    try {
      return fs.statSync(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new PathGuardError('not_found', '경로를 찾을 수 없습니다.');
      throw error;
    }
  }

  private infoPayload() {
    return {
      ok: true,
      app: 'PickleLink',
      version: this.version,
      deviceName: this.device,
      hostname: os.hostname(),
      platform: this.platform,
      arch: process.arch,
      osRelease: os.release(),
      execMode: this.execMode,
      screenCaptureEnabled: this.screenCaptureEnabled,
      screenCaptureAvailable: this.screenAvailable,
      screenControlEnabled: this.inputControlEnabled,
      screenControlAvailable: this.inputAvailable,
      persistentShell: this.persistentShell,
      allowedRoots: this.rootList,
      uptimeSeconds: this.uptimeSeconds,
      stats: this.statsValue,
      endpoints: [
        '/health',
        '/api/help',
        '/api/info',
        '/api/files/list',
        '/api/files/read',
        '/api/files/read-raw',
        '/api/files/write',
        '/api/files/write-raw',
        '/api/files/search',
        '/api/exec',
        '/api/screen',
        '/api/screen/windows',
        '/api/input/mouse',
        '/api/input/keyboard',
        '/api/input/displays',
      ],
    };
  }

  private helpPayload() {
    return {
      ok: true,
      app: 'PickleLink',
      summary: '클라우드 AI(Pickle)가 사용자의 PC에서 허용된 폴더의 파일을 읽고 쓰며, 필요하면 명령을 실행하고 화면을 볼 수 있는 로컬 브리지입니다.',
      auth: '모든 /api 요청은 Authorization: Bearer <토큰> 헤더가 필요합니다. /health만 인증이 없습니다.',
      endpoints: [
        { method: 'GET', path: '/health', desc: '상태 확인 (인증 불필요)' },
        { method: 'GET', path: '/api/info', desc: '기기 이름, OS, 허용 폴더, 명령 실행 모드, 화면 읽기 상태' },
        { method: 'GET', path: '/api/files/list?path=<절대경로>&root=<루트id>', desc: '폴더 항목 목록' },
        { method: 'GET', path: '/api/files/read?path=<절대경로>&encoding=utf8|base64&maxBytes=', desc: '파일 읽기 (기본 utf8)' },
        { method: 'GET', path: '/api/files/read-raw?path=<절대경로>', desc: '파일 원본 바이트 스트림 (큰 파일·이미지·영상용)' },
        { method: 'POST', path: '/api/files/write', desc: 'JSON {path, content, encoding?, createParents?} — 파일 쓰기' },
        { method: 'POST', path: '/api/files/write-raw?path=<절대경로>', desc: '요청 본문을 그대로 파일로 저장 (바이너리)' },
        { method: 'GET', path: '/api/files/search?q=<검색어>&path=<시작폴더>&mode=name|content|both&maxResults=', desc: '파일 이름/내용 검색' },
        { method: 'POST', path: '/api/exec', desc: 'JSON {command, cwd?, timeoutMs?} — 명령 실행(앱에서 허용한 모드일 때만, 상주 셸 세션)' },
        { method: 'GET', path: '/api/screen?display=&window=&maxWidth=', desc: '화면(또는 지정한 창) PNG 캡처 — 앱에서 화면 읽기를 허용해야 함' },
        { method: 'GET', path: '/api/screen/windows', desc: '캡처 가능한 화면·창 목록' },
        {
          method: 'POST',
          path: '/api/input/mouse',
          desc:
            'JSON {action, x, y, imageWidth?, imageHeight?, button?, amount?} — 마우스 조작. action: move|click|doubleClick|down|up|drag|scroll. 화면 조작 허용 필요',
        },
        {
          method: 'POST',
          path: '/api/input/keyboard',
          desc: 'JSON {action, text?, keys?} — 키보드 입력. action: type|press|hotkey (예: ctrl+c, alt+tab, win+r, enter)',
        },
        { method: 'GET', path: '/api/input/displays', desc: '모니터별 DIP·물리 픽셀 크기와 배율 (좌표 환산용)' },
      ],
      notes: [
        '토큰은 Authorization: Bearer 헤더로만 받습니다. URL 쿼리(?token=)에 담으면 프록시·액세스 로그에 남으므로 거부됩니다.',
        'Host 헤더가 127.0.0.1 또는 지금 쓴고 있는 터널 주소가 아니면 421로 거부합니다(DNS 리바인딩 방지).',
        '허용 폴더 밖의 경로, .. 탈출, 심볼릭 링크 탈출은 403으로 거부됩니다.',
        '.ssh, .aws, 브라우저 쿠키/비밀번호, 시스템 폴더 등 민감 경로는 항상 차단됩니다.',
        '화면 읽기가 꺼져 있으면 /api/screen 은 403(screen_disabled)을 돌려줍니다.',
        '화면 조작이 꺼져 있으면 /api/input/* 은 403(input_disabled)을 돌려줍니다. Windows에서만 동작합니다.',
        '모든 요청은 앱의 실시간 로그에 기록됩니다. (키보드로 입력한 내용은 기록하지 않습니다)',
      ],
    };
  }

  private handleList(res: ServerResponse, url: URL, ctx: Ctx): number {
    const root = this.pickRoot(url);
    const target = resolveSafePath(url.searchParams.get('path') ?? '.', this.roots, { platform: this.platform, root });
    const stat = this.statOrThrow(target);
    if (!stat.isDirectory()) {
      sendJson(res, 400, { ok: false, error: 'not_a_directory', message: 'path is a file' });
      return 400;
    }
    ctx.summary = `폴더 목록: ${target}`;
    this.activity('files', `폴더 목록 · ${target}`);
    const entries = fs.readdirSync(target, { withFileTypes: true }).slice(0, MAX_LIST_ENTRIES);
    const items = entries
      .map((entry) => {
        const full = path.join(target, entry.name);
        if (isSensitivePath(full, this.platform)) return null;
        let size = 0;
        let mtimeMs = 0;
        try {
          const st = fs.lstatSync(full);
          size = st.size;
          mtimeMs = st.mtimeMs;
        } catch {
          return null;
        }
        return {
          name: entry.name,
          type: entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'link' : 'file',
          size,
          mtimeMs,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));

    sendJson(res, 200, { ok: true, path: target, count: items.length, truncated: entries.length >= MAX_LIST_ENTRIES, entries: items });
    return 200;
  }

  private handleRead(res: ServerResponse, url: URL, ctx: Ctx): number {
    const root = this.pickRoot(url);
    const target = resolveSafePath(url.searchParams.get('path') ?? '.', this.roots, { platform: this.platform, root });
    const stat = this.statOrThrow(target);
    if (stat.isDirectory()) {
      sendJson(res, 400, { ok: false, error: 'is_directory', message: '폴더는 /api/files/list로 조회하세요.' });
      return 400;
    }
    const encoding = (url.searchParams.get('encoding') ?? 'utf8').toLowerCase() === 'base64' ? 'base64' : 'utf8';
    const requestedMax = Number(url.searchParams.get('maxBytes') ?? this.maxReadBytes);
    const maxBytes = Number.isFinite(requestedMax) ? Math.min(Math.max(1, requestedMax), this.maxReadBytes) : this.maxReadBytes;

    // v0.2.6: 검사한 경로를 그대로 열지 않고, 연 뒤에 최종 경로·파일 동일성을 다시 확인합니다(TOCTOU).
    const opened = openVerifiedRead(target, this.roots, { platform: this.platform });
    const bytesToRead = Math.min(opened.size, maxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    try {
      if (bytesToRead > 0) fs.readSync(opened.fd, buffer, 0, bytesToRead, 0);
    } finally {
      opened.close();
    }
    const size = opened.size;
    ctx.summary = `파일 읽기: ${target}`;
    this.activity('files', `파일 읽기 · ${target}`);
    sendJson(res, 200, {
      ok: true,
      path: target,
      size,
      bytesRead: bytesToRead,
      truncated: size > bytesToRead,
      encoding,
      content: encoding === 'base64' ? buffer.toString('base64') : buffer.toString('utf8'),
      mtimeMs: opened.mtimeMs,
    });
    return 200;
  }

  /** 파일을 base64/JSON 없이 원본 바이트로 흘려보냅니다 (큰 파일·이미지·영상용). */
  private async handleReadRaw(res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    const root = this.pickRoot(url);
    const target = resolveSafePath(url.searchParams.get('path') ?? '.', this.roots, { platform: this.platform, root });
    const stat = this.statOrThrow(target);
    if (stat.isDirectory()) {
      sendJson(res, 400, { ok: false, error: 'is_directory', message: '폴더는 /api/files/list로 조회하세요.' });
      return 400;
    }
    const requested = Number(url.searchParams.get('maxBytes') ?? stat.size);
    // v0.2.6: 검사한 경로를 그대로 열지 않고, 연 뒤에 최종 경로·파일 동일성을 다시 확인합니다(TOCTOU).
    // 헤더를 보내기 전에 열어서, 거부되면 깔끔한 403 응답이 나가게 합니다.
    const opened = openVerifiedRead(target, this.roots, { platform: this.platform });
    const size = opened.size;
    const bytesToSend = Number.isFinite(requested) && requested > 0 ? Math.min(size, Math.floor(requested)) : size;
    const truncated = bytesToSend < size;

    ctx.summary = `파일 원본 전송: ${target} (${bytesToSend}B${truncated ? ', 일부' : ''})`;
    this.activity('files', `파일 전송 · ${path.basename(target)}`);

    const name = path.basename(target);
    res.statusCode = 200;
    res.setHeader('Content-Type', mimeForFile(target));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(bytesToSend));
    res.setHeader('X-PickleLink-Path', encodeURIComponent(target));
    res.setHeader('X-PickleLink-Size', String(size));
    res.setHeader('X-PickleLink-Truncated', truncated ? '1' : '0');
    if (url.searchParams.get('download') === '1') res.setHeader('Content-Disposition', contentDisposition(name));

    if (bytesToSend === 0) {
      opened.close();
      res.end();
      return 200;
    }

    await new Promise<void>((resolve, reject) => {
      const stream = fs.createReadStream(target, {
        fd: opened.fd,
        start: 0,
        end: bytesToSend - 1,
        autoClose: true,
      });
      stream.on('error', (error) => {
        if (!res.writableEnded) res.destroy(error);
        reject(error);
      });
      res.on('close', () => resolve());
      stream.pipe(res);
    });
    return 200;
  }

  private async handleWrite(req: IncomingMessage, res: ServerResponse, ctx: Ctx): Promise<number> {
    const raw = await readBody(req, this.maxWriteBytes + 1024 * 1024);
    let body: { path?: unknown; content?: unknown; encoding?: unknown; createParents?: unknown; root?: unknown };
    try {
      body = JSON.parse(raw.toString('utf8')) as typeof body;
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_json', message: 'JSON 본문이 필요합니다.' });
      return 400;
    }
    if (typeof body.path !== 'string' || typeof body.content !== 'string') {
      sendJson(res, 400, { ok: false, error: 'invalid_body', message: '{path, content} 문자열이 필요합니다.' });
      return 400;
    }
    const encoding = body.encoding === 'base64' ? 'base64' : 'utf8';
    const data = Buffer.from(body.content, encoding);
    if (data.byteLength > this.maxWriteBytes) {
      sendJson(res, 413, { ok: false, error: 'too_large', message: `최대 ${this.maxWriteBytes} bytes까지 쓸 수 있습니다.` });
      return 413;
    }
    const root = this.resolveRootParam(typeof body.root === 'string' ? body.root : undefined);
    const target = resolveSafePath(body.path, this.roots, { platform: this.platform, root });
    const existed = fs.existsSync(target);
    if (existed && fs.statSync(target).isDirectory()) {
      sendJson(res, 409, { ok: false, error: 'is_directory', message: '같은 이름의 폴더가 있습니다.' });
      return 409;
    }
    const dir = path.dirname(target);
    if (!fs.existsSync(dir)) {
      if (body.createParents === false) {
        sendJson(res, 409, { ok: false, error: 'no_parent', message: '상위 폴더가 없습니다.' });
        return 409;
      }
      fs.mkdirSync(dir, { recursive: true });
    }
    // v0.2.6: 쓰기 직전에 상위 폴더가 여전히 허용 폴더 안인지 확인합니다(TOCTOU).
    const dirReal = assertWritableDirectory(dir, this.roots, { platform: this.platform });
    const tmp = path.join(dir, `.picklelink-tmp-${randomUUID()}`);
    try {
      // wx(O_CREAT|O_EXCL): 같은 이름의 링크·파일이 있으면 따라가지 않고 실패합니다.
      writeNewFileExclusive(tmp, data, 0o600);
      assertWritableDirectory(dir, this.roots, { platform: this.platform, expectedReal: dirReal });
      fs.renameSync(tmp, target);
    } catch (error) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw error;
    }
    ctx.summary = `${existed ? '파일 덮어쓰기' : '파일 생성'}: ${target}`;
    this.activity('files', `파일 쓰기 · ${path.basename(target)}`);
    sendJson(res, existed ? 200 : 201, { ok: true, path: target, bytes: data.byteLength, created: !existed });
    return existed ? 200 : 201;
  }

  /** 요청 본문(원본 바이트)을 그대로 파일로 저장합니다. base64 변환·메모리 적재 없이 스트리밍합니다. */
  private async handleWriteRaw(req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    const root = this.pickRoot(url);
    const target = resolveSafePath(url.searchParams.get('path') ?? '', this.roots, { platform: this.platform, root });
    const existed = fs.existsSync(target);
    if (existed && fs.statSync(target).isDirectory()) {
      sendJson(res, 409, { ok: false, error: 'is_directory', message: '같은 이름의 폴더가 있습니다.' });
      return 409;
    }
    const dir = path.dirname(target);
    if (!fs.existsSync(dir)) {
      if (url.searchParams.get('createParents') === '0') {
        sendJson(res, 409, { ok: false, error: 'no_parent', message: '상위 폴더가 없습니다.' });
        return 409;
      }
      fs.mkdirSync(dir, { recursive: true });
    }
    // v0.2.6: 임시 파일을 만들기 전과 rename 직전에 상위 폴더를 다시 확인합니다(TOCTOU).
    const dirReal = assertWritableDirectory(dir, this.roots, { platform: this.platform });

    const limit = this.maxRawWriteBytes;
    let written = 0;
    let kept = 0;
    let tooLarge = false;

    const tmp = path.join(dir, `.picklelink-tmp-${randomUUID()}`);
    const stream = fs.createWriteStream(tmp, { mode: 0o600, flags: 'wx' });
    try {
      for await (const chunk of req) {
        const buf = chunk as Buffer;
        written += buf.byteLength;
        if (written > limit) {
          // 한도를 넘는 순간부터는 연결을 끊지 않고 읽어서 버립니다(클라이언트가 413 응답을 받도록).
          tooLarge = true;
          continue;
        }
        kept += buf.byteLength;
        if (!stream.write(buf)) await once(stream, 'drain');
      }
      await new Promise<void>((resolve, reject) => {
        stream.once('error', reject);
        stream.end(() => resolve());
      });
    } catch (error) {
      stream.destroy();
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      const status = this.errorStatus(error);
      const message = error instanceof Error ? error.message : '파일을 쓰지 못했습니다.';
      if (!res.writableEnded) sendJson(res, status, { ok: false, error: 'write_failed', message });
      return status;
    }

    if (tooLarge) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      sendJson(res, 413, {
        ok: false,
        error: 'too_large',
        message: `본문이 너무 큽니다 (최대 ${limit} bytes).`,
      });
      return 413;
    }
    const bytesWritten = kept;
    try {
      assertWritableDirectory(dir, this.roots, { platform: this.platform, expectedReal: dirReal });
      fs.renameSync(tmp, target);
    } catch (error) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }

    ctx.summary = `${existed ? '파일 덮어쓰기(원본)' : '파일 생성(원본)'}: ${target} (${bytesWritten}B)`;
    this.activity('files', `파일 쓰기 · ${path.basename(target)}`);
    sendJson(res, existed ? 200 : 201, { ok: true, path: target, bytes: bytesWritten, created: !existed });
    return existed ? 200 : 201;
  }

  private async handleSearch(res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (q.length === 0) {
      sendJson(res, 400, { ok: false, error: 'missing_query', message: 'q 파라미터가 필요합니다.' });
      return 400;
    }
    const rawMode = (url.searchParams.get('mode') ?? 'both').toLowerCase();
    const mode = rawMode === 'name' || rawMode === 'content' ? rawMode : 'both';
    const maxResults = Math.min(Math.max(1, Number(url.searchParams.get('maxResults') ?? 50) || 50), 200);
    const caseSensitive = url.searchParams.get('caseSensitive') === '1';
    const root = this.pickRoot(url);
    const start = resolveSafePath(url.searchParams.get('path') ?? '.', this.roots, { platform: this.platform, root });
    ctx.summary = `검색: "${q}" @ ${start}`;
    this.activity('files', `파일 검색 · ${q}`);

    const needle = caseSensitive ? q : q.toLowerCase();
    const results: Array<{ path: string; name: string; type: 'file' | 'dir'; match: 'name' | 'content'; line?: number; preview?: string }> = [];
    let scanned = 0;

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (results.length >= maxResults || depth > 8) return;
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= maxResults) return;
        const full = path.join(dir, entry.name);
        if (isSensitivePath(full, this.platform)) continue;
        if (entry.isSymbolicLink()) continue;
        const haystack = caseSensitive ? entry.name : entry.name.toLowerCase();
        if (entry.isDirectory()) {
          if (mode !== 'content' && haystack.includes(needle)) {
            results.push({ path: full, name: entry.name, type: 'dir', match: 'name' });
          }
          if (SEARCH_SKIP_DIRS.has(entry.name.toLowerCase()) && depth > 0) continue;
          await walk(full, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        scanned += 1;
        let nameMatched = false;
        if (mode !== 'content' && haystack.includes(needle)) {
          nameMatched = true;
          results.push({ path: full, name: entry.name, type: 'file', match: 'name' });
          if (results.length >= maxResults) return;
        }
        if (mode !== 'name') {
          try {
            const stat = await fsp.stat(full);
            if (stat.size > 1_000_000) continue;
            const text = await fsp.readFile(full, 'utf8');
            if (text.includes('\u0000')) continue;
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i += 1) {
              const line = lines[i] ?? '';
              const cmp = caseSensitive ? line : line.toLowerCase();
              if (cmp.includes(needle)) {
                if (!nameMatched) {
                  results.push({
                    path: full,
                    name: entry.name,
                    type: 'file',
                    match: 'content',
                    line: i + 1,
                    preview: line.trim().slice(0, 200),
                  });
                }
                break;
              }
            }
          } catch {
            /* unreadable file — skip */
          }
        }
        if (scanned > 20_000) return;
      }
    };

    const stat = this.statOrThrow(start);
    if (stat.isDirectory()) await walk(start, 0);
    else {
      const haystack = caseSensitive ? path.basename(start) : path.basename(start).toLowerCase();
      if (haystack.includes(needle)) {
        results.push({ path: start, name: path.basename(start), type: 'file', match: 'name' });
      }
    }

    sendJson(res, 200, { ok: true, query: q, mode, count: results.length, truncated: results.length >= maxResults, results });
    return 200;
  }

  private async handleExec(req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    if (this.execMode === 'off') {
      ctx.summary = '명령 실행 차단(꺼짐)';
      sendJson(res, 403, {
        ok: false,
        error: 'exec_disabled',
        message: 'PickleLink에서 명령 실행이 꺼져 있습니다. 앱에서 모드를 켜야 합니다.',
      });
      return 403;
    }
    const raw = await readBody(req, 1024 * 1024);
    let body: { command?: unknown; cwd?: unknown; root?: unknown; timeoutMs?: unknown };
    try {
      body = JSON.parse(raw.toString('utf8')) as typeof body;
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_json', message: 'JSON 본문이 필요합니다.' });
      return 400;
    }
    if (typeof body.command !== 'string' || body.command.trim().length === 0) {
      sendJson(res, 400, { ok: false, error: 'invalid_body', message: '{command} 문자열이 필요합니다.' });
      return 400;
    }
    if (body.command.length > 4000) {
      sendJson(res, 413, { ok: false, error: 'command_too_long', message: '명령이 너무 깁니다.' });
      return 413;
    }
    const root = this.resolveRootParam(typeof body.root === 'string' ? body.root : undefined);
    const cwd = resolveSafePath(typeof body.cwd === 'string' && body.cwd ? body.cwd : '.', this.roots, {
      platform: this.platform,
      root,
    });
    if (!this.statOrThrow(cwd).isDirectory()) {
      sendJson(res, 400, { ok: false, error: 'not_a_directory', message: 'cwd must be a folder inside the allowed roots' });
      return 400;
    }
    const requestedTimeout = Number(body.timeoutMs ?? this.execTimeoutMs);
    const timeoutMs = Number.isFinite(requestedTimeout) ? Math.min(Math.max(1_000, requestedTimeout), MAX_EXEC_TIMEOUT_MS) : this.execTimeoutMs;

    if (this.execMode === 'approve') {
      const approval = await this.awaitApproval(body.command, cwd);
      if (!approval) {
        ctx.summary = `명령 실행 거부: ${body.command}`;
        sendJson(res, 403, { ok: false, error: 'not_approved', message: 'PC 사용자가 이 명령을 승인하지 않았습니다.' });
        return 403;
      }
    }

    ctx.summary = `명령 실행: ${body.command}`;
    this.activity('exec', body.command);
    const execOptions = {
      cwd,
      timeoutMs,
      maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
      platform: this.platform,
    };
    const result = this.runner
      ? await this.runner.run(body.command, execOptions)
      : await runCommand(body.command, execOptions);
    sendJson(res, result.ok ? 200 : 422, { ...result, cwd, command: body.command });
    return result.ok ? 200 : 422;
  }

  private screenGuard(res: ServerResponse, ctx: Ctx): number | null {
    if (!this.screenCaptureEnabled) {
      ctx.summary = '화면 읽기 차단(꺼짐)';
      sendJson(res, 403, {
        ok: false,
        error: 'screen_disabled',
        message: 'PickleLink에서 화면 읽기가 꺼져 있습니다. 앱에서 켜야 합니다.',
      });
      return 403;
    }
    if (!this.screenHooks) {
      ctx.summary = '화면 읽기 불가(환경)';
      sendJson(res, 503, {
        ok: false,
        error: 'screen_unavailable',
        message: '이 실행 환경에서는 화면 캡처를 사용할 수 없습니다.',
      });
      return 503;
    }
    return null;
  }

  private async handleScreen(res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    const blocked = this.screenGuard(res, ctx);
    if (blocked !== null) return blocked;
    const hooks = this.screenHooks as ScreenHooks;

    const windowId = url.searchParams.get('window') ?? undefined;
    const displayId = url.searchParams.get('display') ?? undefined;
    const maxWidth = Number(url.searchParams.get('maxWidth') ?? 0) || undefined;
    const maxHeight = Number(url.searchParams.get('maxHeight') ?? 0) || undefined;

    ctx.summary = windowId ? `화면 캡처(창 ${windowId})` : '화면 캡처';
    this.activity('screen', windowId ? `창 캡처 · ${windowId}` : '전체 화면 캡처');
    try {
      const shot = await hooks.capture({ windowId, displayId, maxWidth, maxHeight });
      ctx.summary = `화면 캡처: ${shot.name} (${shot.width}×${shot.height}, ${shot.png.byteLength}B)`;
      if (url.searchParams.get('format') === 'json') {
        sendJson(res, 200, {
          ok: true,
          id: shot.id,
          name: shot.name,
          width: shot.width,
          height: shot.height,
          bytes: shot.png.byteLength,
          pngBase64: shot.png.toString('base64'),
        });
        return 200;
      }
      res.setHeader('X-PickleLink-Screen', encodeURIComponent(shot.name));
      res.setHeader('X-PickleLink-Width', String(shot.width));
      res.setHeader('X-PickleLink-Height', String(shot.height));
      sendBinary(res, 200, shot.png, 'image/png');
      return 200;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'capture failed';
      ctx.summary = `화면 캡처 실패: ${message}`;
      sendJson(res, 500, { ok: false, error: 'capture_failed', message });
      return 500;
    }
  }

  private async handleScreenWindows(res: ServerResponse, ctx: Ctx): Promise<number> {
    const blocked = this.screenGuard(res, ctx);
    if (blocked !== null) return blocked;
    const hooks = this.screenHooks as ScreenHooks;
    ctx.summary = '캡처 가능한 화면·창 목록';
    try {
      const sources = await hooks.list();
      sendJson(res, 200, {
        ok: true,
        screens: sources.filter((s) => s.kind === 'screen'),
        windows: sources.filter((s) => s.kind === 'window'),
        count: sources.length,
      });
      return 200;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'list failed';
      sendJson(res, 500, { ok: false, error: 'capture_failed', message });
      return 500;
    }
  }

  private inputGuard(res: ServerResponse, ctx: Ctx): number | null {
    if (!this.inputControlEnabled) {
      ctx.summary = '화면 조작 차단(꺼짐)';
      sendJson(res, 403, {
        ok: false,
        error: 'input_disabled',
        message: 'PickleLink에서 화면 조작(원격 마우스·키보드)이 꺼져 있습니다. 앱의 권한 탭에서 켜야 합니다.',
      });
      return 403;
    }
    if (!this.inputHooks || !this.inputHooks.available) {
      ctx.summary = '화면 조작 불가(환경)';
      sendJson(res, 503, {
        ok: false,
        error: 'input_unavailable',
        message: '이 실행 환경에서는 원격 화면 조작을 사용할 수 없습니다. Windows에서만 지원합니다.',
      });
      return 503;
    }
    return null;
  }

  private async readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
    const raw = await readBody(req, MAX_INPUT_BODY_BYTES);
    if (raw.byteLength === 0) throw new InputError('bad_request', '요청 본문(JSON)이 필요합니다.');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new InputError('bad_request', 'JSON 본문을 해석하지 못했습니다.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InputError('bad_request', 'JSON 객체를 보내 주세요.');
    }
    return parsed as Record<string, unknown>;
  }

  private async handleMouseInput(req: IncomingMessage, res: ServerResponse, ctx: Ctx): Promise<number> {
    const blocked = this.inputGuard(res, ctx);
    if (blocked !== null) return blocked;
    const input = this.inputHooks as InputHooks;
    const body = await this.readJsonObject(req);
    const action = String(body.action ?? '').trim();
    const allowed = ['move', 'click', 'doubleClick', 'down', 'up', 'drag', 'scroll'];
    if (!allowed.includes(action)) {
      ctx.summary = `화면 조작 거부: 알 수 없는 동작 ${action || '(없음)'}`;
      throw new InputError('bad_request', `지원하지 않는 마우스 동작입니다: ${action || '(없음)'}. ${allowed.join('|')} 중 하나를 쓰세요.`);
    }
    const at = this.describePoint(body);
    ctx.summary = `화면 조작 · 마우스 ${action}${at}`;
    this.activity('screen', `마우스 ${action}${at}`);
    const result = await input.mouse(body as unknown as MouseRequest);
    ctx.summary = `화면 조작 · 마우스 ${action}${result.x !== undefined && result.y !== undefined ? ` (${result.x}, ${result.y})` : ''}`;
    sendJson(res, 200, { ...result, action });
    return 200;
  }

  private async handleKeyboardInput(req: IncomingMessage, res: ServerResponse, ctx: Ctx): Promise<number> {
    const blocked = this.inputGuard(res, ctx);
    if (blocked !== null) return blocked;
    const input = this.inputHooks as InputHooks;
    const body = await this.readJsonObject(req);
    if (typeof body.action !== 'string') throw new InputError('bad_request', 'action(type|press|hotkey)이 필요합니다.');
    const allowed = ['type', 'press', 'hotkey'];
    const action = String(body.action).trim();
    if (!allowed.includes(action)) {
      ctx.summary = `화면 조작 거부: 알 수 없는 동작 ${action}`;
      throw new InputError('bad_request', `지원하지 않는 키보드 동작입니다: ${action}. ${allowed.join('|')} 중 하나를 쓰세요.`);
    }
    // 입력한 글자·키 내용은 로그에 남기지 않습니다(비밀번호 등).
    const size = action === 'type' ? `${String(body.text ?? '').length}자` : '키 조합';
    ctx.summary = `화면 조작 · 키보드 ${action} (${size})`;
    this.activity('screen', `키보드 ${action}`);
    const result = await input.keyboard(body as unknown as KeyboardRequest);
    sendJson(res, 200, { ...result, action });
    return 200;
  }

  private async handleInputDisplays(res: ServerResponse, ctx: Ctx): Promise<number> {
    const blocked = this.inputGuard(res, ctx);
    if (blocked !== null) return blocked;
    const input = this.inputHooks as InputHooks;
    const displays = await input.displays();
    ctx.summary = `화면 조작 · 모니터 ${displays.length}개`;
    sendJson(res, 200, {
      ok: true,
      count: displays.length,
      displays: describeDisplays(displays),
      hint: 'x·y 는 보통 /api/screen 으로 받은 PNG 픽셀을 그대로 쓰고 imageWidth·imageHeight 를 함께 보내면 됩니다.',
    });
    return 200;
  }

  private describePoint(body: Record<string, unknown>): string {
    const x = typeof body.x === 'number' ? Math.round(body.x) : undefined;
    const y = typeof body.y === 'number' ? Math.round(body.y) : undefined;
    if (x !== undefined && y !== undefined) return ` (${x}, ${y})`;
    if (body.action === 'drag' && body.to && typeof body.to === 'object') {
      const to = body.to as { x?: unknown; y?: unknown };
      if (typeof to.x === 'number' && typeof to.y === 'number') return ` → (${Math.round(to.x)}, ${Math.round(to.y)})`;
    }
    return '';
  }

  private async awaitApproval(command: string, cwd: string): Promise<boolean> {
    const id = randomUUID();
    const request: ApprovalRequest = {
      id,
      command,
      cwd,
      createdAt: Date.now(),
      expiresAt: Date.now() + this.approvalTimeoutMs,
    };
    const decision = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(id);
        resolve(false);
      }, this.approvalTimeoutMs);
      this.pendingApprovals.set(id, { resolve, timer });
    });
    if (this.requestApprovalHook) {
      return this.requestApprovalHook(request);
    }
    this.onApprovalRequest?.(request);
    return decision;
  }
}

export { DEFAULT_EXEC_TIMEOUT_MS };
