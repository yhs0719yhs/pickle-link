import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface FindOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  extraDirs?: string[];
}

export interface FoundCloudflared {
  found: boolean;
  path?: string;
  source?: 'env' | 'path' | 'appdata' | 'common';
}

const BINARY = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

function candidates(options: FindOptions): Array<{ file: string; source: 'env' | 'path' | 'appdata' | 'common' }> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const bin = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const list: Array<{ file: string; source: 'env' | 'path' | 'appdata' | 'common' }> = [];

  const explicit = platform === 'win32' ? env.PICKLELINK_CLOUDFLARED : env.PICKLELINK_CLOUDFLARED;
  if (explicit) list.push({ file: explicit, source: 'env' });

  const pathDirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) list.push({ file: path.join(dir, bin), source: 'path' });

  for (const dir of options.extraDirs ?? []) list.push({ file: path.join(dir, bin), source: 'appdata' });

  if (platform === 'win32') {
    const programFiles = env['ProgramFiles'] ?? 'C:\\Program Files';
    list.push({ file: path.join(programFiles, 'cloudflared', 'cloudflared.exe'), source: 'common' });
    const localAppData = env.LOCALAPPDATA;
    if (localAppData) list.push({ file: path.join(localAppData, 'cloudflared', 'cloudflared.exe'), source: 'common' });
  } else {
    for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/snap/bin']) {
      list.push({ file: path.join(dir, 'cloudflared'), source: 'common' });
    }
    if (env.HOME) list.push({ file: path.join(env.HOME, '.local', 'bin', 'cloudflared'), source: 'common' });
  }
  return list;
}

export function findCloudflared(options: FindOptions = {}): FoundCloudflared {
  for (const candidate of candidates(options)) {
    try {
      const stat = fs.statSync(candidate.file);
      if (stat.isFile()) return { found: true, path: candidate.file, source: candidate.source };
    } catch {
      /* keep looking */
    }
  }
  return { found: false };
}

export function cloudflaredDownloadUrl(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const base = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
  if (platform === 'win32') {
    return arch === 'arm64' ? `${base}/cloudflared-windows-arm64.exe` : `${base}/cloudflared-windows-amd64.exe`;
  }
  if (platform === 'darwin') {
    return arch === 'arm64' ? `${base}/cloudflared-darwin-arm64.tgz` : `${base}/cloudflared-darwin-amd64.tgz`;
  }
  if (arch === 'arm64') return `${base}/cloudflared-linux-arm64`;
  if (arch === 'arm') return `${base}/cloudflared-linux-arm`;
  return `${base}/cloudflared-linux-amd64`;
}

export interface DownloadOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (receivedBytes: number, totalBytes: number | null) => void;
  fetchImpl?: typeof fetch;
}

/** Downloads the official cloudflared binary into `destDir` and returns its path. */
export async function downloadCloudflared(destDir: string, options: DownloadOptions = {}): Promise<string> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const doFetch = options.fetchImpl ?? fetch;
  await fsp.mkdir(destDir, { recursive: true });
  const url = cloudflaredDownloadUrl(platform, arch);
  const isTgz = url.endsWith('.tgz');
  const binaryName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const target = path.join(destDir, binaryName);
  const tmp = `${target}.download`;

  const response = await doFetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`cloudflared 다운로드 실패 (HTTP ${response.status})`);
  const totalHeader = response.headers.get('content-length');
  const total = totalHeader ? Number(totalHeader) : null;
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      options.onProgress?.(received, total);
    }
  }
  const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  await fsp.writeFile(tmp, buffer, { mode: 0o755 });

  if (isTgz) {
    // macOS ships a .tgz containing the plain binary.
    const tar = spawn('tar', ['-xzf', tmp, '-C', destDir], { windowsHide: true });
    await new Promise<void>((resolve, reject) => {
      tar.on('error', reject);
      tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
    });
    await fsp.rm(tmp, { force: true });
    // The archive extracts as "cloudflared".
    const extracted = path.join(destDir, 'cloudflared');
    if (!fs.existsSync(extracted) && fs.existsSync(target)) return target;
    if (fs.existsSync(extracted)) {
      await fsp.chmod(extracted, 0o755).catch(() => undefined);
      if (extracted !== target) await fsp.rename(extracted, target);
    }
    return target;
  }

  await fsp.rename(tmp, target);
  if (platform !== 'win32') await fsp.chmod(target, 0o755).catch(() => undefined);
  return target;
}

export function parseTunnelUrl(line: string): string | null {
  const match = /https:\/\/(?:[a-z0-9-]+\.)?trycloudflare\.com/i.exec(line);
  return match ? match[0] : null;
}

export interface QuickTunnelHandlers {
  onUrl?: (url: string) => void;
  /** 한 번 발급됐던 URL 이 무효가 됐을 때 (예: 폴백 재시도로 새 URL 을 받는 경우) */
  onUrlLost?: (reason: string) => void;
  onLine?: (line: string) => void;
  /** 마지막 cloudflared 로그 줄이 error 에 함께 담겨 옵니다. */
  onExit?: (code: number | null, error?: string) => void;
  /** 지금 시도 중인 터널 프로토콜 (quic / auto) */
  onProtocol?: (protocol: string) => void;
}

export interface QuickTunnelOptions {
  /** quic 를 먼저 시도하고 실패하면 기본(auto)으로 되돌아갈지 (기본 false = auto 만 사용) */
  preferQuic?: boolean;
  /** URL 이 이 시간 안에 나오지 않으면 quic 시도를 포기 (기본 12초) */
  urlTimeoutMs?: number;
  /** 터널이 뜬 뒤 이 시간 안에 비정상 종료하면 auto 로 폴백 (기본 30초) */
  fallbackWindowMs?: number;
}

export function tunnelArgs(localUrl: string, protocol?: string): string[] {
  const args = ['tunnel', '--url', localUrl, '--no-autoupdate', '--loglevel', 'info'];
  if (protocol) args.push('--protocol', protocol);
  return args;
}

const LOG_TAIL = 5;
const DETAIL_LIMIT = 320;

/**
 * Cloudflare Quick Tunnel.
 *
 * v0.2.1 부터는 기본값이 `--protocol auto`(http2 우선, 가능하면 quic) 입니다. UDP 기반
 * QUIC 을 먼저 시도하도록 옵션을 준 경우에도, cloudflared 가 trycloudflare URL 을 HTTP 로
 * 먼저 찍은 뒤 UDP 7844 엣지 연결에 실패해 죽는 일이 있어(가정용 회선·방화벽), URL 이 이미
 * 나왔더라도 시작 30초 안의 비정상 종료는 auto 로 조용히 다시 시도합니다.
 */
export class QuickTunnel {
  private child: ChildProcessWithoutNullStreams | null = null;
  private publicUrl = '';
  private buffer = '';
  private binaryPath = '';
  private localUrl = '';
  private handlers: QuickTunnelHandlers = {};
  private options: QuickTunnelOptions = {};
  private attempt: 'quic' | 'auto' = 'auto';
  private urlTimer: NodeJS.Timeout | null = null;
  private retried = false;
  private preferred = false;
  private launchedAt = 0;
  private logTail: string[] = [];

  get url(): string {
    return this.publicUrl;
  }

  get running(): boolean {
    return this.child !== null;
  }

  get protocol(): string {
    return this.attempt;
  }

  start(binaryPath: string, localUrl: string, handlers: QuickTunnelHandlers = {}, options: QuickTunnelOptions = {}): void {
    if (this.child) return;
    this.binaryPath = binaryPath;
    this.localUrl = localUrl;
    this.handlers = handlers;
    this.options = options;
    this.preferred = options.preferQuic === true;
    this.attempt = this.preferred ? 'quic' : 'auto';
    this.retried = false;
    this.publicUrl = '';
    this.buffer = '';
    this.logTail = [];
    this.launch();
  }

  private launch(): void {
    const child = spawn(this.binaryPath, tunnelArgs(this.localUrl, this.attempt === 'quic' ? 'quic' : undefined), {
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' },
    }) as ChildProcessWithoutNullStreams;
    this.child = child;
    this.buffer = '';
    this.logTail = [];
    this.launchedAt = Date.now();
    this.handlers.onProtocol?.(this.attempt);

    const handle = (chunk: Buffer, stream: 'out' | 'err') => {
      this.buffer += chunk.toString('utf8');
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        this.remember(line, stream);
        this.handlers.onLine?.(line);
        if (!this.publicUrl) {
          const url = parseTunnelUrl(line);
          if (url) {
            this.publicUrl = url;
            this.clearUrlTimer();
            this.handlers.onUrl?.(url);
          }
        }
      }
    };

    child.stdout.on('data', (chunk: Buffer) => handle(chunk, 'out'));
    child.stderr.on('data', (chunk: Buffer) => handle(chunk, 'err'));
    child.on('error', (error) => {
      const current = this.child === child;
      if (current) this.child = null;
      this.clearUrlTimer();
      if (!current) return;
      this.handlers.onExit?.(null, this.describeExit(null, error.message));
    });
    child.on('close', (code) => {
      // fallback() 이 이미 다음 시도를 띄웠거나 stop() 으로 정리된 경우엔 보고하지 않는다.
      const current = this.child === child;
      if (current) this.child = null;
      this.clearUrlTimer();
      if (!current) return;
      if (this.shouldFallback(code)) {
        this.fallback(code);
        return;
      }
      this.handlers.onExit?.(code, code === 0 ? undefined : this.describeExit(code));
    });

    if (this.attempt === 'quic') {
      const timer = setTimeout(() => {
        if (!this.publicUrl && this.child === child) this.fallback(null);
      }, this.options.urlTimeoutMs ?? 12_000);
      timer.unref?.();
      this.urlTimer = timer;
    }
  }

  /** 마지막 cloudflared 로그 줄을 보관합니다 (오류 메시지에 함께 남겨 디버깅에 씁니다). */
  private remember(line: string, stream: 'out' | 'err'): void {
    // cloudflared 는 대부분 stderr 로 로그를 냅니다. stdout 은 URL/배너 수준이라 뒤에 둡니다.
    const text = line.trim();
    if (!text) return;
    this.logTail.push(stream === 'err' ? text : `[stdout] ${text}`);
    if (this.logTail.length > LOG_TAIL) this.logTail.shift();
  }

  private lastErrorLine(): string {
    for (let i = this.logTail.length - 1; i >= 0; i -= 1) {
      const line = this.logTail[i];
      if (line && /\bERR\b|error|failed|fatal|unable to/i.test(line)) return line;
    }
    return this.logTail[this.logTail.length - 1] ?? '';
  }

  private describeExit(code: number | null, reason?: string): string {
    const base = `cloudflared가 종료되었습니다 (code ${code ?? 'unknown'})`;
    const detail = (reason ?? this.lastErrorLine()).slice(0, DETAIL_LIMIT).trim();
    return detail ? `${base}: ${detail}` : `${base}.`;
  }

  /**
   * quic 시도가 실패했고 아직 auto 로 되돌아가지 않았다면 재시도해야 한다.
   * URL 이 이미 찍힌 뒤(핸드셰이크 단계) 죽는 경우도 시작 30초 안이면 폴백합니다.
   */
  private shouldFallback(code: number | null): boolean {
    if (!this.preferred || this.retried) return false;
    if (this.attempt !== 'quic') return false;
    if (code === 0) return false;
    if (this.publicUrl.length === 0) return true;
    return Date.now() - this.launchedAt <= (this.options.fallbackWindowMs ?? 30_000);
  }

  private fallback(code: number | null): void {
    this.retried = true;
    this.attempt = 'auto';
    this.clearUrlTimer();
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        /* ignore */
      }
    }
    const reason = this.lastErrorLine();
    this.handlers.onLine?.(
      `QUIC 터널이 연결되지 않아 기본 프로토콜로 다시 시도합니다 (${reason || `code ${code ?? 'timeout'}`}).`,
    );
    if (this.publicUrl) {
      this.handlers.onUrlLost?.(`QUIC 터널이 ${code === null ? '응답 없이' : `code ${code} 로`} 끊겨 새 주소로 다시 연결합니다.`);
    }
    this.publicUrl = '';
    this.launch();
  }

  private clearUrlTimer(): void {
    if (this.urlTimer) {
      clearTimeout(this.urlTimer);
      this.urlTimer = null;
    }
  }

  async stop(): Promise<void> {
    this.clearUrlTimer();
    const child = this.child;
    if (!child) return;
    this.child = null;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once('close', done);
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        child.kill('SIGTERM');
      }
      setTimeout(() => {
        if (child.pid && child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
        resolve();
      }, 3_000);
    });
    this.publicUrl = '';
  }
}
