import { spawn } from 'node:child_process';

export interface ExecOptions {
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface ExecResult {
  ok: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
  /** 'worker' = 상주 셸 세션에서 실행, 'spawn' = 매번 새 프로세스 */
  runner: 'worker' | 'spawn';
}

/** /api/exec 이 명령을 실행할 때 쓰는 실행기(상주 셸 워커 등) 공통 인터페이스. */
export interface CommandRunner {
  readonly kind: 'worker' | 'spawn';
  run(command: string, options: ExecOptions): Promise<ExecResult>;
  dispose?(): void;
}

export const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
export const MAX_EXEC_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;

export function clampTimeout(value: number | undefined, fallback = DEFAULT_EXEC_TIMEOUT_MS): number {
  const requested = Number.isFinite(value) ? Number(value) : fallback;
  return Math.min(Math.max(1_000, requested), MAX_EXEC_TIMEOUT_MS);
}

export function clampOutputBytes(value: number | undefined): number {
  return Math.max(1_024, Number.isFinite(value) ? Number(value) : DEFAULT_MAX_OUTPUT_BYTES);
}

/**
 * Runs a command through the platform shell inside `cwd` (already validated by
 * the path guard). Output is capped and the process is killed on timeout.
 *
 * 이 함수는 매 호출마다 셸 프로세스를 새로 띄우는 "한 번짜리" 실행기입니다.
 * 서버는 기본적으로 상주 셸 워커(`shell-worker.ts`)를 쓰고, 워커를 만들 수 없거나
 * 이미 죽은 뒤 복구까지 실패했을 때만 이 경로로 되돌아옵니다.
 */
export function runCommand(command: string, options: ExecOptions): Promise<ExecResult> {
  const timeoutMs = clampTimeout(options.timeoutMs);
  const maxBytes = clampOutputBytes(options.maxOutputBytes);
  const started = Date.now();
  const platform = options.platform ?? process.platform;

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let outBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const child = spawn(command, {
      cwd: options.cwd,
      shell: true,
      windowsHide: true,
      env: options.env ?? process.env,
    });

    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: !timedOut && code === 0 && !truncated,
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        truncated,
        durationMs: Date.now() - started,
        runner: 'spawn',
      });
    };

    const collect = (chunk: Buffer, into: 'stdout' | 'stderr') => {
      if (outBytes >= maxBytes) {
        truncated = true;
        return;
      }
      const remaining = maxBytes - outBytes;
      const piece = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      outBytes += piece.byteLength;
      if (chunk.byteLength > remaining) truncated = true;
      if (into === 'stdout') stdout += piece.toString('utf8');
      else stderr += piece.toString('utf8');
    };

    child.stdout?.on('data', (c: Buffer) => collect(c, 'stdout'));
    child.stderr?.on('data', (c: Buffer) => collect(c, 'stderr'));

    const killTree = () => {
      if (child.pid === undefined) return;
      if (platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        child.kill('SIGKILL');
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      setTimeout(() => finish(null, 'SIGKILL'), 3_000);
    }, timeoutMs);

    child.on('error', (error) => {
      stderr += `${stderr ? '\n' : ''}${error.message}`;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}
