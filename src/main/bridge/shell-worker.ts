import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import {
  clampOutputBytes,
  clampTimeout,
  runCommand,
  type CommandRunner,
  type ExecOptions,
  type ExecResult,
} from './exec.js';

/**
 * 상주 셸 워커.
 *
 * v0.1.x의 /api/exec 은 요청마다 `cmd.exe`(또는 sh) 프로세스를 새로 띄웠습니다.
 * Windows 에서 이 비용이 200~600ms 라 "피클이 느리다"는 체감의 큰 부분이었습니다.
 * 여기서는 셸 프로세스 하나를 띄워 두고 stdin 으로 명령을 흘려보냅니다.
 *
 * 프로토콜(사람이 읽을 수 있게 유지):
 *   cd <작업폴더>
 *   <사용자 명령>
 *   printf '\n__PL_END__<nonce>:%d\n' "$?"        (POSIX)
 *   echo. / echo __PL_END__<nonce>:%ERRORLEVEL%   (Windows cmd)
 *
 * - 마커는 명령마다 새로 만드는 난수라 출력과 섞일 수 없습니다.
 * - 타임아웃·크래시가 나면 그 셸 프로세스를 통째로 죽이고 다음 요청 때 새로 띄웁니다(자동 복구).
 * - 셸을 아예 띄우지 못하면 기존 `runCommand`(매번 새 프로세스)로 되돌아갑니다.
 */

export const DEFAULT_IDLE_MS = 5 * 60_000;
/** 셸 세션을 띄운 뒤 마커 프로토콜이 실제로 도는지 확인하는 데 주는 시간 */
const PROBE_TIMEOUT_MS = 4_000;
/**
 * stdout 과 stderr 는 서로 다른 파이프라서 도착 순서가 보장되지 않습니다.
 * 종료 마커를 본 뒤에도 stderr 에 남아 있는 조각을 받아 내기 위해 아주 짧게 흘려보냅니다.
 */
const MARKER_DRAIN_MS = 30;
const MAX_STDERR_CHARS = 200_000;

interface ShellSpec {
  file: string;
  args: string[];
  prelude: string[];
  platform: NodeJS.Platform;
}

function posixShellFile(): string {
  for (const candidate of ['/bin/bash', '/usr/bin/bash', '/bin/sh']) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return '/bin/sh';
}

export function shellSpec(platform: NodeJS.Platform = process.platform): ShellSpec {
  if (platform === 'win32') {
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/Q', '/D'],
      // chcp 65001: 한글 출력이 깨지지 않도록 UTF-8 코드페이지로 맞춥니다.
      prelude: ['@echo off', 'chcp 65001>nul'],
      platform,
    };
  }
  return {
    file: posixShellFile(),
    args: ['--noprofile', '--norc', '-s'],
    prelude: ['set +e', 'unset CDPATH', 'export TERM=dumb', 'ulimit -c 0 2>/dev/null || true'],
    platform,
  };
}

function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function scriptFor(platform: NodeJS.Platform, cwd: string, command: string, nonce: string): string {
  if (platform === 'win32') {
    return [`cd /d "${cwd.replace(/"/g, '""')}"`, command, 'echo.', `echo __PL_END__${nonce}:%ERRORLEVEL%`, ''].join('\r\n');
  }
  return [`cd -- ${quotePosix(cwd)} || :`, command, `printf '\\n__PL_END__${nonce}:%d\\n' "$?"`, ''].join('\n');
}

export const MARKER_PATTERN = /\r?\n__PL_END__([0-9a-f]+):(-?\d+)\r?\n/;

export function stripMarker(out: string): string {
  return out.replace(/\r?\n__PL_END__[0-9a-f]+:-?\d+\r?\n?$/, '');
}

interface Running {
  nonce: string;
  resolve: (result: ExecResult) => void;
  startedAt: number;
  limit: number;
  out: string;
  err: string;
  outBytes: number;
  errBytes: number;
  scan: string;
  truncated: boolean;
  timedOut: boolean;
  /** 진단용 completed 카운터에 포함할지 (프로토콜 확인용 probe 는 제외) */
  count: boolean;
  /** 마커를 본 뒤 남은 stderr 를 받아 내는 중인지 */
  draining: boolean;
  drainTimer: NodeJS.Timeout | null;
  timer: NodeJS.Timeout;
}

export class ShellWorker implements CommandRunner {
  readonly kind = 'worker' as const;

  private readonly spec: ShellSpec;
  private readonly env: NodeJS.ProcessEnv;
  private readonly idleMs: number;
  private child: ChildProcessWithoutNullStreams | null = null;
  private running: Running | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  /** 이 세션에서 마커 프로토콜이 정상 동작하는 것을 확인했는지 */
  private verified = false;
  /** 확인에 실패해 이 세션을 포기했는지 (그 뒤로는 매번 새 프로세스로 실행) */
  private verifiedFailed = false;

  /** 이 세션이 지금까지 정상 처리한 명령 수 (진단·테스트용) */
  completed = 0;
  /** 셸 세션을 새로 띄운 횟수 (진단·테스트용) */
  spawns = 0;

  constructor(options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; idleMs?: number } = {}) {
    this.spec = shellSpec(options.platform);
    this.env = options.env ?? process.env;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  }

  /** 살아 있는 셸 세션이 있는지 */
  get alive(): boolean {
    return this.child !== null;
  }

  run(command: string, options: ExecOptions): Promise<ExecResult> {
    if (this.disposed) return runCommand(command, options);
    const next = this.chain.then(
      () => this.execute(command, options),
      () => this.execute(command, options),
    );
    this.chain = next.catch(() => undefined);
    return next;
  }

  dispose(): void {
    this.disposed = true;
    this.clearIdle();
    this.dropChild();
    const running = this.running;
    if (running) {
      clearTimeout(running.timer);
      if (running.drainTimer) clearTimeout(running.drainTimer);
      this.running = null;
      running.resolve(this.result(running, null, false, 'PickleLink가 종료되어 실행이 중단되었습니다.'));
    }
  }

  private result(running: Running, code: number | null, ok: boolean, stderr?: string): ExecResult {
    return {
      ok,
      code,
      signal: null,
      stdout: stripMarker(running.out),
      stderr: stderr !== undefined ? stderr : running.err,
      timedOut: running.timedOut,
      truncated: running.truncated,
      durationMs: Date.now() - running.startedAt,
      runner: 'worker',
    };
  }

  private async execute(command: string, options: ExecOptions): Promise<ExecResult> {
    const timeoutMs = clampTimeout(options.timeoutMs);
    const limit = clampOutputBytes(options.maxOutputBytes);

    const child = this.ensureChild();
    if (!child) return runCommand(command, options);

    // 첫 명령 전에 "마커 프로토콜이 이 셸에서 실제로 도는지"를 한 번 확인합니다.
    // Windows cmd 파이프 환경이 예상과 다르면 조용히 v0.1 방식(매번 새 프로세스)으로 되돌아갑니다.
    if (!this.verified && !this.verifiedFailed) {
      const probe = await this.attempt(child, '', options.cwd, PROBE_TIMEOUT_MS, 4_096, false);
      if (probe.timedOut || probe.code === null) {
        this.verifiedFailed = true;
        this.dropChild();
        return runCommand(command, options);
      }
      this.verified = true;
    }

    const active = this.ensureChild();
    if (!active) return runCommand(command, options);
    return this.attempt(active, command, options.cwd, timeoutMs, limit);
  }

  private attempt(
    child: ChildProcessWithoutNullStreams,
    command: string,
    cwd: string,
    timeoutMs: number,
    limit: number,
    count = true,
  ): Promise<ExecResult> {
    const started = Date.now();
    const nonce = randomBytes(6).toString('hex');
    const script = scriptFor(this.spec.platform, cwd, command, nonce);

    return new Promise<ExecResult>((resolve) => {
      const timer = setTimeout(() => {
        const running = this.running;
        if (!running) return;
        running.timedOut = true;
        this.running = null;
        this.dropChild();
        resolve({
          ok: false,
          code: null,
          signal: 'SIGKILL',
          stdout: stripMarker(running.out),
          stderr: running.err,
          timedOut: true,
          truncated: running.truncated,
          durationMs: Date.now() - started,
          runner: 'worker',
        });
      }, timeoutMs);
      timer.unref?.();

      this.running = {
        nonce,
        resolve,
        startedAt: started,
        limit,
        out: '',
        err: '',
        outBytes: 0,
        errBytes: 0,
        scan: '',
        truncated: false,
        timedOut: false,
        count,
        draining: false,
        drainTimer: null,
        timer,
      };
      this.clearIdle();

      try {
        child.stdin.write(script);
      } catch {
        this.finish(null, '셸에 명령을 전달하지 못했습니다.');
      }
    });
  }

  private ensureChild(): ChildProcessWithoutNullStreams | null {
    if (this.child) return this.child;
    if (this.disposed) return null;
    try {
      const child = spawn(this.spec.file, this.spec.args, {
        windowsHide: true,
        env: { ...this.env, NO_COLOR: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      }) as ChildProcessWithoutNullStreams;
      this.child = child;
      this.spawns += 1;

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => this.onData(chunk, 'out'));
      child.stderr.on('data', (chunk: string) => this.onData(chunk, 'err'));

      child.on('error', (error) => {
        if (this.child === child) this.child = null;
        this.finish(null, error.message);
      });
      child.on('close', (code) => {
        if (this.child === child) this.child = null;
        const running = this.running;
        if (running) {
          this.finish(code, running.err || `셸 세션이 예기치 않게 종료되었습니다 (code ${code ?? 'null'}).`);
        }
      });
      child.stdin.on('error', () => {
        /* EPIPE — close 핸들러가 정리합니다. */
      });

      try {
        child.stdin.write(`${this.spec.prelude.join('\n')}\n`);
      } catch {
        /* 준비 줄을 못 보내도 명령 자체는 이어서 시도합니다. */
      }
      this.scheduleIdle();
      return child;
    } catch {
      this.child = null;
      return null;
    }
  }

  private onData(chunk: string, stream: 'out' | 'err'): void {
    const running = this.running;
    if (!running) return;

    if (running.draining) {
      // 마커 뒤에 도착한 것은 stderr 꼬리뿐입니다(stdout 은 마커가 마지막). 남은 stderr 만 받습니다.
      if (stream === 'err' && running.errBytes < MAX_STDERR_CHARS) {
        const room = MAX_STDERR_CHARS - running.errBytes;
        running.err += chunk.length > room ? chunk.slice(0, room) : chunk;
        running.errBytes += chunk.length;
      }
      return;
    }

    running.scan = (running.scan + chunk).slice(-4096);

    if (stream === 'out') {
      const room = running.limit - running.outBytes;
      if (room > 0) {
        const piece = chunk.length > room ? chunk.slice(0, room) : chunk;
        running.out += piece;
        running.outBytes += piece.length;
        if (chunk.length > room) running.truncated = true;
      } else {
        running.truncated = true;
      }
    } else if (running.errBytes < MAX_STDERR_CHARS) {
      const room = MAX_STDERR_CHARS - running.errBytes;
      running.err += chunk.length > room ? chunk.slice(0, room) : chunk;
      running.errBytes += chunk.length;
    } else {
      running.errBytes += chunk.length;
    }

    const match = MARKER_PATTERN.exec(running.scan);
    if (!match || match[1] !== running.nonce) return;

    const code = Number(match[2]);
    clearTimeout(running.timer);
    running.draining = true;

    const complete = () => {
      if (running.drainTimer) {
        clearTimeout(running.drainTimer);
        running.drainTimer = null;
      }
      if (this.running === running) this.running = null;
      if (running.count) this.completed += 1;
      this.scheduleIdle();
      running.resolve({
        ok: code === 0 && !running.truncated,
        code,
        signal: null,
        stdout: stripMarker(running.out),
        stderr: running.err,
        timedOut: false,
        truncated: running.truncated,
        durationMs: Date.now() - running.startedAt,
        runner: 'worker',
      });
    };

    const drain = setTimeout(complete, MARKER_DRAIN_MS);
    drain.unref?.();
    running.drainTimer = drain;
  }

  private finish(code: number | null, error?: string): void {
    const running = this.running;
    if (!running) return;
    clearTimeout(running.timer);
    if (running.drainTimer) clearTimeout(running.drainTimer);
    this.running = null;
    this.scheduleIdle();
    running.resolve(this.result(running, code, false, error ?? running.err));
  }

  private kill(child: ChildProcessWithoutNullStreams): void {
    const pid = child.pid;
    try {
      if (this.spec.platform === 'win32' && pid) {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      /* ignore */
    }
  }

  private dropChild(): void {
    const child = this.child;
    this.child = null;
    this.clearIdle();
    if (child) this.kill(child);
  }

  private scheduleIdle(): void {
    this.clearIdle();
    if (this.disposed) return;
    const timer = setTimeout(() => {
      if (!this.running) this.dropChild();
    }, this.idleMs);
    timer.unref?.();
    this.idleTimer = timer;
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}

/**
 * 워커 여러 개를 돌려 주는 풀. 명령 하나가 오래 걸려도 다른 요청이 줄 서지 않습니다.
 * (한 셸 안에서는 순서를 지키고, 요청은 노는 워커로 보냅니다.)
 */
export class ShellWorkerPool implements CommandRunner {
  readonly kind = 'worker' as const;

  private readonly size: number;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly idleMs: number;
  private readonly workers: ShellWorker[] = [];
  private cursor = 0;
  private disposed = false;

  constructor(options: { size?: number; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; idleMs?: number } = {}) {
    this.size = Math.max(1, Math.min(4, options.size ?? 2));
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  }

  get sessions(): number {
    return this.workers.length;
  }

  get warmSessions(): number {
    return this.workers.filter((worker) => worker.alive).length;
  }

  async run(command: string, options: ExecOptions): Promise<ExecResult> {
    if (this.disposed) return runCommand(command, options);
    const worker = this.pick();
    try {
      return await worker.run(command, options);
    } catch {
      return runCommand(command, options);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const worker of this.workers) worker.dispose();
    this.workers.length = 0;
  }

  private pick(): ShellWorker {
    if (this.workers.length < this.size) {
      const worker = new ShellWorker({ platform: this.platform, env: this.env, idleMs: this.idleMs });
      this.workers.push(worker);
      return worker;
    }
    const index = this.cursor % this.workers.length;
    this.cursor += 1;
    const worker = this.workers[index];
    if (!worker) {
      const fresh = new ShellWorker({ platform: this.platform, env: this.env, idleMs: this.idleMs });
      this.workers.push(fresh);
      return fresh;
    }
    return worker;
  }
}
