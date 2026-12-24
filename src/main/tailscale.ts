import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { TailscaleState } from '../shared/types.js';
import { extractTailscaleAuthUrl } from '../shared/tailscale.js';
import {
  TAILSCALE_INSTALL_HINT,
  TAILSCALE_LOGIN_HINT,
  TAILSCALE_STATUS_ARGS,
  parseTailscaleStatus,
  tailscaleFunnelCommandCandidates,
  tailscaleFunnelOffCommandCandidates,
} from './tunnel-modes.js';

/**
 * Tailscale Funnel (고정 tailnet 주소).
 *
 * - `tailscale status --json` 의 Self.DNSName 에서 `https://<dnsname>` 을 얻습니다.
 * - `tailscale funnel --bg http://127.0.0.1:<port>` (구버전은 `--bg <port>`) 로 443 HTTPS Funnel 을 엽니다.
 * - 중지할 때는 `tailscale funnel --bg off` → `tailscale funnel reset` 순서로 시도합니다.
 */

export interface FindTailscaleOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  extraDirs?: string[];
}

export interface FoundTailscale {
  found: boolean;
  path?: string;
  source?: 'env' | 'path' | 'common';
}

/** macOS GUI(Finder)에서 켠 앱은 PATH 가 `/usr/bin:/bin:/usr/sbin:/sbin` 뿐이라 공통 설치 경로를 반드시훑습니다. */
export const MAC_TAILSCALE_APP_BINARY = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

export function tailscaleCandidates(options: FindTailscaleOptions): Array<{ file: string; source: 'env' | 'path' | 'common' }> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const bin = platform === 'win32' ? 'tailscale.exe' : 'tailscale';
  const list: Array<{ file: string; source: 'env' | 'path' | 'common' }> = [];

  if (env.PICKLELINK_TAILSCALE) list.push({ file: env.PICKLELINK_TAILSCALE, source: 'env' });

  const pathDirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) list.push({ file: path.join(dir, bin), source: 'path' });

  for (const dir of options.extraDirs ?? []) list.push({ file: path.join(dir, bin), source: 'common' });

  if (platform === 'win32') {
    const programFiles = env['ProgramFiles'] ?? 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    list.push({ file: path.join(programFiles, 'Tailscale', 'tailscale.exe'), source: 'common' });
    list.push({ file: path.join(programFilesX86, 'Tailscale', 'tailscale.exe'), source: 'common' });
    const localAppData = env.LOCALAPPDATA;
    if (localAppData) list.push({ file: path.join(localAppData, 'Tailscale', 'tailscale.exe'), source: 'common' });
  } else if (platform === 'darwin') {
    // 공식 macOS 앱(직접 내려받은 버전·Mac App Store 버전 모두)은 앱 번들 안에 CLI 가 들어 있습니다.
    list.push({ file: MAC_TAILSCALE_APP_BINARY, source: 'common' });
    // Homebrew(Apple Silicon → /opt/homebrew, Intel → /usr/local)와 공식 설치 스크립트
    for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      list.push({ file: path.join(dir, 'tailscale'), source: 'common' });
    }
    if (env.HOME) {
      list.push({ file: path.join(env.HOME, 'bin', 'tailscale'), source: 'common' });
      list.push({ file: path.join(env.HOME, '.local', 'bin', 'tailscale'), source: 'common' });
    }
  } else {
    for (const dir of ['/usr/local/bin', '/usr/bin', '/bin', '/snap/bin', '/usr/sbin']) {
      list.push({ file: path.join(dir, 'tailscale'), source: 'common' });
    }
  }
  return list;
}

export function findTailscale(options: FindTailscaleOptions = {}): FoundTailscale {
  for (const candidate of tailscaleCandidates(options)) {
    try {
      const stat = fs.statSync(candidate.file);
      if (stat.isFile()) return { found: true, path: candidate.file, source: candidate.source };
    } catch {
      /* keep looking */
    }
  }
  return { found: false };
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** 짧은 CLI 명령을 실행하고 출력만 모읍니다 (타임아웃 시 프로세스를 죽입니다). */
export function runTailscaleCommand(file: string, args: string[], timeoutMs = 15_000): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, { windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) });
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish({ code: null, stdout, stderr, error: '명령 시간이 초과되었습니다.' });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish({ code: null, stdout, stderr, error: error.message }));
    child.on('close', (code) => finish({ code, stdout, stderr }));
  });
}

/** tailscale 상태를 읽어 UI 가 그대로 쓸 수 있는 형태로 돌려줍니다. */
export async function readTailscaleStatus(
  binPath: string,
  timeoutMs = 15_000,
  platform: NodeJS.Platform = process.platform,
): Promise<TailscaleState> {
  const result = await runTailscaleCommand(binPath, TAILSCALE_STATUS_ARGS, timeoutMs);
  const info = parseTailscaleStatus(result.stdout || '');
  const state: TailscaleState = {
    installed: true,
    path: binPath,
    checkedAt: Date.now(),
    backendState: info.backendState || undefined,
    loggedIn: info.loggedIn,
    dnsName: info.dnsName,
    publicUrl: info.publicUrl,
    version: info.version,
  };
  if (result.code !== 0 || result.error) {
    const detail =
      (result.stderr || result.error || '')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-1)[0] ?? '';
    return {
      ...state,
      loggedIn: false,
      error: detail ? friendlyTailscaleError(detail, platform) : 'Tailscale 상태를 확인하지 못했습니다.',
    };
  }
  if (info.error) return { ...state, loggedIn: false, error: info.error };
  return state;
}

/** Tailscale 이 뱉는 영문 오류를 사용자가 바로 할 수 있는 안내로 바꿉니다. */
export function friendlyTailscaleError(text: string, platform: NodeJS.Platform = process.platform): string {
  const raw = String(text ?? '').trim();
  const tail = raw ? ` (${raw.slice(0, 200)})` : '';
  const mac = platform === 'darwin';
  const installHint = mac ? `https://tailscale.com/download/mac` : TAILSCALE_INSTALL_HINT;
  if (/not logged in|needslogin|logged out|login required|no current user/i.test(raw)) {
    return `Tailscale 에 로그인되어 있지 않습니다. 앱의 ${TAILSCALE_LOGIN_HINT} 를 눌러 브라우저 로그인을 마쳐 주세요.${tail}`;
  }
  if (/funnel is not enabled|https is not enabled|not enabled on this tailnet|funnel not available|enable https/i.test(raw)) {
    return `이 tailnet 에서 Funnel/HTTPS 가 꺼져 있습니다. 안내된 활성화 링크를 열어 HTTPS Certificates 와 funnel 노드를 켜 주세요.${tail}`;
  }
  if (mac && /app store|sandbox|network extension|use the (tailscale )?(menu bar|gui)|gui.*(is running|not running)/i.test(raw)) {
    return `macOS Tailscale 앱(메뉴 막대)에서 로그인·연결 상태를 확인한 뒤 상태 새로고침을 눌러 주세요. CLI 가 계속 실패하면 https://tailscale.com/download/mac 에서 받은 앱을 설치해 주세요.${tail}`;
  }
  if (/failed to connect to local tailscaled|tailscaled.*not running|service.*not running|is the tailscale service running/i.test(raw)) {
    return mac
      ? `Tailscale 앱이 실행 중인지 확인해 주세요. 메뉴 막대의 Tailscale 앱을 연 뒤 다시 확인하고, 설치되어 있지 않다면 ${installHint} 에서 설치해 주세요.${tail}`
      : `Tailscale 서비스가 실행 중이 아닙니다. Tailscale 앱을 실행한 뒤 다시 확인해 주세요. 설치되어 있지 않다면 ${installHint}.${tail}`;
  }
  if (/permission denied|access is denied|sudo|administrator/i.test(raw)) {
    return mac
      ? `권한이 부족합니다. Tailscale 앱(메뉴 막대)이 실행 중인지 확인하고, 시스템 설정의 개인정보 보호 및 보안에서 Tailscale 권한을 확인해 주세요.${tail}`
      : `권한이 부족합니다. Tailscale 앱이 실행 중인지 확인하고, 필요하면 관리자 권한으로 시도해 주세요.${tail}`;
  }
  return raw ? `Tailscale 명령이 실패했습니다: ${raw.slice(0, 240)}` : 'Tailscale 명령이 실패했습니다.';
}

export interface TailscaleTunnelHandlers {
  onUrl?: (url: string) => void;
  onLine?: (line: string) => void;
  /** Funnel/HTTPS 승인이 필요할 때 Tailscale 이 알려주는 활성화 주소 */
  onAuthUrl?: (url: string) => void;
}

export interface TailscaleStartResult {
  ok: boolean;
  url?: string;
  error?: string;
  /** Funnel/HTTPS 승인을 켜야 할 때 열어 줄 주소 */
  authUrl?: string;
}

export class TailscaleTunnel {
  private bin = '';
  private port = 0;
  private active = false;
  private handlers: TailscaleTunnelHandlers = {};
  private commands: string[] = [];
  private publicUrl = '';
  private lastAuthUrl = '';

  get running(): boolean {
    return this.active;
  }

  /** 마지막으로 확인된 Funnel 활성화 주소 (없으면 빈 문자열) */
  get authUrl(): string {
    return this.lastAuthUrl;
  }

  get url(): string {
    return this.publicUrl;
  }

  /** 실행했던 명령 (UI 진단용, 토큰 없음) */
  get commandLog(): string[] {
    return [...this.commands];
  }

  async start(
    binPath: string,
    port: number,
    handlers: TailscaleTunnelHandlers = {},
    options: { timeoutMs?: number; status?: TailscaleState } = {},
  ): Promise<TailscaleStartResult> {
    this.bin = binPath;
    this.port = port;
    this.handlers = handlers;
    this.commands = [];
    this.publicUrl = '';
    this.lastAuthUrl = '';
    this.active = false;

    const timeoutMs = options.timeoutMs ?? 30_000;
    let lastError = '';
    let opened = false;

    for (const args of tailscaleFunnelCommandCandidates(port)) {
      this.commands.push(`tailscale ${args.join(' ')}`);
      const result = await runTailscaleCommand(binPath, args, timeoutMs);
      const text = `${result.stderr}\n${result.stdout}`.trim();
      this.handlers.onLine?.(`tailscale ${args.join(' ')} → code ${result.code ?? 'timeout'}${text ? ` · ${text.split(/\r?\n/).filter(Boolean).slice(-1)[0]}` : ''}`);
      if (result.code === 0) {
        opened = true;
        break;
      }
      lastError = text || result.error || '';
      // 로그인/권한/활성화 문제는 명령 형식을 바꿔도 같으므로 바로 안내로 넘어갑니다.
      const authUrl = extractTailscaleAuthUrl(lastError);
      if (authUrl) {
        this.lastAuthUrl = authUrl;
        this.handlers.onAuthUrl?.(authUrl);
      }
      if (/not logged in|needslogin|logged out|funnel is not enabled|https is not enabled|not enabled on this tailnet|permission denied|access is denied/i.test(lastError)) {
        break;
      }
    }

    if (!opened) {
      const authUrl = this.lastAuthUrl || extractTailscaleAuthUrl(lastError);
      if (authUrl) this.handlers.onAuthUrl?.(authUrl);
      return { ok: false, error: friendlyTailscaleError(lastError), authUrl: authUrl || undefined };
    }

    // Funnel 은 이미 열렸습니다. 주소를 읽지 못해도 stop() 으로 내릴 수 있게 상태를 남깁니다.
    this.active = true;
    const status = options.status ?? (await readTailscaleStatus(binPath, timeoutMs));
    if (!status.dnsName) {
      await this.stop();
      return {
        ok: false,
        error: status.error ?? 'Funnel 은 열렸지만 tailnet DNS 이름(Self.DNSName)을 읽지 못했습니다. Tailscale 에 로그인되어 있는지 확인해 주세요.',
      };
    }
    this.publicUrl = status.publicUrl ?? `https://${status.dnsName}`;
    this.active = true;
    this.handlers.onUrl?.(this.publicUrl);
    return { ok: true, url: this.publicUrl };
  }

  async stop(): Promise<void> {
    if (!this.bin || !this.active) return;
    for (const args of tailscaleFunnelOffCommandCandidates()) {
      const result = await runTailscaleCommand(this.bin, args, 15_000);
      if (result.code === 0) break;
    }
    this.active = false;
    this.publicUrl = '';
  }
}
