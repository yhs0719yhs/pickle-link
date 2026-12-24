import { spawn, type ChildProcess } from 'node:child_process';
import type { CommandResult } from './tailscale.js';
import type { TailscaleState } from '../shared/types.js';
import { tailscaleInstallCommand as tailscaleInstallCommandFor } from '../shared/tailscale.js';
import {
  TAILSCALE_LOGIN_ARGS,
  extractTailscaleAuthUrl,
  parseWingetProgress,
  tailscaleManualInstallHint,
} from '../shared/tailscale.js';

/**
 * Tailscale 원클릭 설치(winget)·로그인(`tailscale up`) 실행기 (v0.2.4).
 *
 * - 긴 출력(winget 진행 막대, tailscale 로그인 안내)을 줄 단위로 흘려보내 UI 가 바로 보여줄 수 있게 합니다.
 * - 출력에서 `https://login.tailscale.com/...` 주소를 찾으면 onAuthUrl 로 알립니다(브라우저 열기·링크 표시용).
 * - 앱을 종료하거나 로그인을 취소하면 cancel() 로 자식 프로세스를 정리합니다.
 */

export interface TailscaleSetupHooks {
  /** 의미 있는 출력 한 줄 */
  onLine?: (line: string) => void;
  /** winget 진행률(0~100) */
  onProgress?: (percent: number) => void;
  /** 로그인·Funnel 활성화 주소 (같은 주소는 한 번만) */
  onAuthUrl?: (url: string) => void;
}

export interface TailscaleSetupRunOptions extends TailscaleSetupHooks {
  timeoutMs?: number;
  platform?: NodeJS.Platform | string;
}

/** 터미널 색상·제어 문자 제거 (winget 진행 막대가 화면을 어지럽히지 않게) */
export function stripAnsi(text: string): string {
  return String(text ?? '')
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

export class TailscaleSetupRunner {
  private child: ChildProcess | null = null;

  get running(): boolean {
    return this.child !== null;
  }

  /** Windows: winget 으로 Tailscale 설치. macOS/Linux 는 공식 설치 페이지 안내만 돌려줍니다. */
  install(options: TailscaleSetupRunOptions = {}): Promise<CommandResult> {
    const platform = options.platform ?? process.platform;
    const command = tailscaleInstallCommandFor(platform);
    if (!command) {
      return Promise.resolve({
        code: null,
        stdout: '',
        stderr: '',
        error: `이 운영체제에서는 원클릭 설치를 지원하지 않습니다. ${tailscaleManualInstallHint(platform)}`,
      });
    }
    return this.run(command.file, command.args, options);
  }

  /** `tailscale up` — 인증이 필요하면 출력에 로그인 주소가 찍힙니다. */
  login(binPath: string, options: TailscaleSetupRunOptions = {}): Promise<CommandResult> {
    return this.run(binPath, TAILSCALE_LOGIN_ARGS, options);
  }

  /** 진행 중인 설치·로그인을 중단합니다. */
  cancel(): void {
    const child = this.child;
    if (!child) return;
    try {
      child.kill('SIGKILL');
    } catch {
      /* 이미 끝난 프로세스 */
    }
  }

  private run(file: string, args: string[], options: TailscaleSetupRunOptions): Promise<CommandResult> {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let lastAuthUrl = '';
      const timeoutMs = options.timeoutMs ?? 10 * 60_000;

      const finish = (result: CommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        resolve(result);
      };

      let child: ChildProcess;
      try {
        child = spawn(file, args, { windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
      } catch (error) {
        resolve({
          code: null,
          stdout: '',
          stderr: '',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      this.child = child;

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        finish({ code: null, stdout, stderr, error: '명령 시간이 초과되었습니다.' });
      }, timeoutMs);
      timer.unref?.();

      const handle = (chunk: Buffer, stdoutChunk: boolean) => {
        const text = chunk.toString('utf8');
        if (stdoutChunk) stdout += text;
        else stderr += text;
        // 진행 막대는 \r 로 계속 덮어써서 한 줄에 여러 조각이 섞여 옵니다.
        for (const piece of text.split(/\r\n|\r|\n/)) {
          const line = stripAnsi(piece).replace(/\s+$/g, '').trim();
          if (!line) continue;
          const percent = parseWingetProgress(line);
          if (percent !== undefined) {
            options.onProgress?.(percent);
            // 진행률만 있는 줄은 로그로 보내지 않습니다.
            if (/^[\s\d.%█▓▒░■▬▮▯\-\\|/]+$/.test(line)) continue;
          }
          options.onLine?.(line);
          const url = extractTailscaleAuthUrl(line);
          if (url && url !== lastAuthUrl) {
            lastAuthUrl = url;
            options.onAuthUrl?.(url);
          }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => handle(chunk, true));
      child.stderr?.on('data', (chunk: Buffer) => handle(chunk, false));
      child.on('error', (error) => finish({ code: null, stdout, stderr, error: error.message }));
      child.on('close', (code) => finish({ code, stdout, stderr }));
    });
  }
}

export interface WaitForTailscaleOptions {
  binPath: string;
  readStatus: (binPath: string) => Promise<TailscaleState>;
  timeoutMs?: number;
  intervalMs?: number;
  onTick?: (state: TailscaleState, elapsedMs: number) => void;
  /** true 를 돌려주면 기다리기를 그만둡니다(로그인 프로세스가 끝난 경우 등). */
  shouldStop?: () => boolean;
  /** 테스트에서 시간을 줄이기 위해 갈아끼울 수 있습니다. */
  sleep?: (ms: number) => Promise<void>;
}

export interface WaitForTailscaleResult {
  ok: boolean;
  state: TailscaleState;
  timedOut: boolean;
  stopped: boolean;
  attempts: number;
}

/** `tailscale up` 이 끝난 뒤 로그인(Running) 상태가 될 때까지 상태를 다시 읽습니다. */
export async function waitForTailscaleRunning(options: WaitForTailscaleOptions): Promise<WaitForTailscaleResult> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const intervalMs = options.intervalMs ?? 2_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = Date.now();
  let state: TailscaleState = { installed: false, loggedIn: false };
  let attempts = 0;

  while (Date.now() - startedAt <= timeoutMs) {
    if (options.shouldStop?.()) {
      return { ok: state.loggedIn, state, timedOut: false, stopped: true, attempts };
    }
    attempts += 1;
    state = await options.readStatus(options.binPath);
    options.onTick?.(state, Date.now() - startedAt);
    if (state.loggedIn) return { ok: true, state, timedOut: false, stopped: false, attempts };
    await sleep(intervalMs);
  }

  state = await options.readStatus(options.binPath);
  return { ok: state.loggedIn, state, timedOut: !state.loggedIn, stopped: false, attempts };
}
