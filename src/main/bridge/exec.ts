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
}

export const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
export const MAX_EXEC_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;

/**
 * Runs a command through the platform shell inside `cwd` (already validated by
 * the path guard). Output is capped and the process is killed on timeout.
 */
export function runCommand(command: string, options: ExecOptions): Promise<ExecResult> {
  const timeoutMs = Math.min(Math.max(1_000, options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS), MAX_EXEC_TIMEOUT_MS);
  const maxBytes = Math.max(1_024, options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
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
