import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  isNamedTunnelConnected,
  maskSecret,
  namedTunnelArgs,
  redactSecrets,
  type TunnelProtocol,
} from './tunnel-modes.js';

/**
 * Cloudflare Named Tunnel (고정 주소).
 *
 * `cloudflared tunnel --protocol http2 run --token <TOKEN>` 으로 실행합니다.
 * 토큰은 spawn 인자로만 쓰고, 로그·오류 메시지에서는 항상 마스킹합니다.
 * 공개 주소는 cloudflared 가 알려주지 않으므로 사용자가 입력한 고정 주소를 그대로 씁니다.
 */

export interface NamedTunnelHandlers {
  /** "Registered tunnel connection" 로그를 봤을 때 한 번 호출 */
  onConnected?: (publicUrl: string) => void;
  onLine?: (line: string) => void;
  /** 마지막 로그 줄이 error 에 함께 담깁니다 (토큰은 마스킹됨). */
  onExit?: (code: number | null, error?: string) => void;
  /** 연결 완료 로그가 제한 시간 안에 오지 않았을 때 (프로세스는 main 이 정리) */
  onTimeout?: (detail: string) => void;
}

export interface NamedTunnelOptions {
  token: string;
  publicUrl: string;
  protocol?: TunnelProtocol;
  /** 연결 완료 로그를 기다리는 시간 (기본 30초) */
  connectTimeoutMs?: number;
}

const LOG_TAIL = 5;
const DETAIL_LIMIT = 320;

export class NamedTunnel {
  private child: ChildProcessWithoutNullStreams | null = null;
  private token = '';
  private publicUrl = '';
  private handlers: NamedTunnelHandlers = {};
  private buffer = '';
  private logTail: string[] = [];
  private connected = false;
  private timer: NodeJS.Timeout | null = null;

  get running(): boolean {
    return this.child !== null;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get url(): string {
    return this.connected ? this.publicUrl : '';
  }

  start(binaryPath: string, options: NamedTunnelOptions, handlers: NamedTunnelHandlers = {}): void {
    if (this.child) return;
    this.token = options.token;
    this.publicUrl = options.publicUrl;
    this.handlers = handlers;
    this.connected = false;
    this.buffer = '';
    this.logTail = [];

    const child = spawn(binaryPath, namedTunnelArgs(options.token, { protocol: options.protocol }), {
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' },
    }) as ChildProcessWithoutNullStreams;
    this.child = child;

    const handle = (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? '';
      for (const raw of lines) {
        if (!raw.trim()) continue;
        const line = redactSecrets(raw.trim(), [this.token]);
        this.logTail.push(line);
        if (this.logTail.length > LOG_TAIL) this.logTail.shift();
        this.handlers.onLine?.(line);
        if (!this.connected && isNamedTunnelConnected(line)) {
          this.connected = true;
          this.clearTimer();
          this.handlers.onConnected?.(this.publicUrl);
        }
      }
    };

    child.stdout.on('data', (chunk: Buffer) => handle(chunk));
    child.stderr.on('data', (chunk: Buffer) => handle(chunk));

    child.on('error', (error) => {
      const current = this.child === child;
      if (current) this.child = null;
      this.clearTimer();
      if (!current) return;
      this.connected = false;
      this.handlers.onExit?.(null, this.describeExit(null, error.message));
    });

    child.on('close', (code) => {
      const current = this.child === child;
      if (current) this.child = null;
      this.clearTimer();
      if (!current) return;
      this.connected = false;
      this.handlers.onExit?.(code, code === 0 ? undefined : this.describeExit(code));
    });

    const timer = setTimeout(() => {
      if (this.connected || this.child !== child) return;
      this.handlers.onTimeout?.(this.describeExit(null, '연결 완료 로그가 제한 시간 안에 오지 않았습니다.'));
    }, options.connectTimeoutMs ?? 30_000);
    timer.unref?.();
    this.timer = timer;
  }

  private describeExit(code: number | null, reason?: string): string {
    const base = `cloudflared 고정 터널이 ${code === null ? '응답 없이' : `code ${code} 로`} 끝났습니다`;
    const raw = reason ?? this.lastErrorLine();
    const detail = redactSecrets(raw, [this.token]).slice(0, DETAIL_LIMIT).trim();
    return detail ? `${base}: ${detail}` : `${base}.`;
  }

  private lastErrorLine(): string {
    for (let i = this.logTail.length - 1; i >= 0; i -= 1) {
      const line = this.logTail[i];
      if (line && /\bERR\b|error|failed|fatal|unable to|invalid/i.test(line)) return line;
    }
    return this.logTail[this.logTail.length - 1] ?? '';
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** 토큰이 로그에 섞여 나가지 않도록 마스킹 값만 돌려줍니다. */
  tokenMask(): string {
    return maskSecret(this.token);
  }

  async stop(): Promise<void> {
    this.clearTimer();
    const child = this.child;
    if (!child) return;
    this.child = null;
    await new Promise<void>((resolve) => {
      child.once('close', () => resolve());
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
    this.connected = false;
  }
}
