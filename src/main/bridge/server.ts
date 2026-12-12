import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { extractBearer, generateToken, hashToken, verifyToken } from '../security/token.js';
import { PathGuardError, isInside, resolveSafePath } from '../security/paths.js';
import { isSensitivePath } from '../security/sensitive.js';
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  MAX_EXEC_TIMEOUT_MS,
  runCommand,
} from './exec.js';
import type { AllowedRoot, ApprovalRequest, ExecMode, RequestLogEntry } from '../../shared/types.js';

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
  approvalTimeoutMs?: number;
  onLog?: (entry: RequestLogEntry) => void;
  onApprovalRequest?: (request: ApprovalRequest) => void;
  requestApproval?: (request: ApprovalRequest) => Promise<boolean>;
  onTokenRotated?: (token: string) => void;
}

interface Ctx {
  summary: string;
}

const DEFAULT_READ_BYTES = 2 * 1024 * 1024;
const DEFAULT_WRITE_BYTES = 8 * 1024 * 1024;
const MAX_LIST_ENTRIES = 1_000;
const SEARCH_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__', '.cache']);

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
  private readonly approvalTimeoutMs: number;
  private readonly onLog?: (entry: RequestLogEntry) => void;
  private readonly onApprovalRequest?: (request: ApprovalRequest) => void;
  private readonly requestApprovalHook?: (request: ApprovalRequest) => Promise<boolean>;
  private readonly onTokenRotated?: (token: string) => void;

  private deviceNameValue: string | null = null;
  private server: http.Server | null = null;
  private sockets = new Set<import('node:net').Socket>();
  private actualPort = 0;
  private startedAt = 0;
  private publicUrl = '';
  private pendingApprovals = new Map<string, { resolve: (v: boolean) => void; timer: NodeJS.Timeout }>();

  constructor(options: BridgeServerOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 4587;
    this.roots = [...(options.roots ?? [])];
    this.execMode = options.execMode ?? 'off';
    this.token = options.token ?? generateToken();
    this.tokenHash = hashToken(this.token);
    this.version = options.version ?? '0.1.0';
    this.deviceName = options.deviceName ?? os.hostname();
    this.platform = options.platform ?? process.platform;
    this.execTimeoutMs = options.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_READ_BYTES;
    this.maxWriteBytes = options.maxWriteBytes ?? DEFAULT_WRITE_BYTES;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 120_000;
    this.onLog = options.onLog;
    this.onApprovalRequest = options.onApprovalRequest;
    this.requestApprovalHook = options.requestApproval;
    this.onTokenRotated = options.onTokenRotated;
    this.publicUrl = options.publicUrl ?? '';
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

  get rootList(): AllowedRoot[] {
    return this.roots.map((p) => ({ id: rootIdFor(p), path: p, label: path.basename(p) || p }));
  }

  setPublicUrl(url: string): void {
    this.publicUrl = url;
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
    return [
      'PickleLink 연결 정보',
      `기기: ${this.device}`,
      `주소(HTTPS): ${base}`,
      `토큰: ${this.token || '(차단됨 — 앱에서 재발급 필요)'}`,
      `허용 폴더:\n${roots}`,
      `명령 실행: ${execLabel}`,
      '',
      '사용법 (Bearer 인증):',
      `  curl -H "Authorization: Bearer <토큰>" ${base}/api/info`,
      '  GET  /health                  상태 확인(인증 불필요)',
      '  GET  /api/info                기기/폴더/설정',
      '  GET  /api/files/list?path=    폴더 목록',
      '  GET  /api/files/read?path=    파일 읽기(utf8|base64)',
      '  POST /api/files/write         파일 쓰기 {path, content, encoding?}',
      '  GET  /api/files/search?q=     이름/내용 검색',
      '  POST /api/exec                명령 실행 {command, cwd?}',
      '',
      '모든 파일 작업은 허용 폴더 안에서만 동작하고, .ssh·브라우저 비밀번호 같은 민감 경로는 차단됩니다.',
    ].join('\n');
  }

  private log(entry: Omit<RequestLogEntry, 'id'>): void {
    const full: RequestLogEntry = { id: randomUUID(), ...entry };
    this.onLog?.(full);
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
      const code = error instanceof PathGuardError ? error.code : 'internal_error';
      sendJson(res, status, { ok: false, error: code, message });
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

  private async route(req: IncomingMessage, res: ServerResponse, url: URL, ctx: Ctx): Promise<number> {
    const route = url.pathname.replace(/\/+$/, '') || '/';

    if (route === '/health') {
      ctx.summary = '상태 확인';
      sendJson(res, 200, { ok: true, app: 'PickleLink', version: this.version, time: new Date().toISOString() });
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
      case 'POST /api/files/write':
        return this.handleWrite(req, res, ctx);
      case 'GET /api/files/search':
        return this.handleSearch(res, url, ctx);
      case 'POST /api/exec':
        return this.handleExec(req, res, url, ctx);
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
      allowedRoots: this.rootList,
      endpoints: ['/health', '/api/help', '/api/info', '/api/files/list', '/api/files/read', '/api/files/write', '/api/files/search', '/api/exec'],
      uptimeSeconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
    };
  }

  private helpPayload() {
    return {
      ok: true,
      app: 'PickleLink',
      summary: '클라우드 AI(Pickle)가 사용자의 PC에서 허용된 폴더의 파일을 읽고 쓰며, 필요하면 명령을 실행하는 로컬 브리지입니다.',
      auth: '모든 /api 요청은 Authorization: Bearer <토큰> 헤더가 필요합니다. /health만 인증이 없습니다.',
      endpoints: [
        { method: 'GET', path: '/health', desc: '상태 확인 (인증 불필요)' },
        { method: 'GET', path: '/api/info', desc: '기기 이름, OS, 허용 폴더, 명령 실행 모드' },
        { method: 'GET', path: '/api/files/list?path=<절대경로>&root=<루트id>', desc: '폴더 항목 목록' },
        { method: 'GET', path: '/api/files/read?path=<절대경로>&encoding=utf8|base64&maxBytes=', desc: '파일 읽기 (기본 utf8)' },
        { method: 'POST', path: '/api/files/write', desc: 'JSON {path, content, encoding?, createParents?} — 파일 쓰기' },
        { method: 'GET', path: '/api/files/search?q=<검색어>&path=<시작폴더>&mode=name|content|both&maxResults=', desc: '파일 이름/내용 검색' },
        { method: 'POST', path: '/api/exec', desc: 'JSON {command, cwd?, timeoutMs?} — 명령 실행(앱에서 허용한 모드일 때만)' },
      ],
      notes: [
        '허용 폴더 밖의 경로, .. 탈출, 심볼릭 링크 탈출은 403으로 거부됩니다.',
        '.ssh, .aws, 브라우저 쿠키/비밀번호, 시스템 폴더 등 민감 경로는 항상 차단됩니다.',
        '모든 요청은 앱의 실시간 로그에 기록됩니다.',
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
    const bytesToRead = Math.min(stat.size, maxBytes);

    const buffer = Buffer.alloc(bytesToRead);
    const fd = fs.openSync(target, 'r');
    try {
      fs.readSync(fd, buffer, 0, bytesToRead, 0);
    } finally {
      fs.closeSync(fd);
    }
    ctx.summary = `파일 읽기: ${target}`;
    sendJson(res, 200, {
      ok: true,
      path: target,
      size: stat.size,
      bytesRead: bytesToRead,
      truncated: stat.size > bytesToRead,
      encoding,
      content: encoding === 'base64' ? buffer.toString('base64') : buffer.toString('utf8'),
      mtimeMs: stat.mtimeMs,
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
    const tmp = path.join(dir, `.picklelink-tmp-${randomUUID()}`);
    try {
      fs.writeFileSync(tmp, data, { mode: 0o600 });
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
    sendJson(res, existed ? 200 : 201, { ok: true, path: target, bytes: data.byteLength, created: !existed });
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
    const result = await runCommand(body.command, {
      cwd,
      timeoutMs,
      maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
      platform: this.platform,
    });
    sendJson(res, result.ok ? 200 : 422, { ...result, cwd, command: body.command });
    return result.ok ? 200 : 422;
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
