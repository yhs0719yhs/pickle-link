import type { TunnelMode } from '../shared/types.js';

/**
 * 터널 방식별 순수 함수 모음 (v0.2.3).
 *
 * Electron 없이 테스트할 수 있게 인자 생성·주소 검증·토큰 마스킹·Tailscale 상태 파싱만 모았습니다.
 * 실제 프로세스 실행은 named-tunnel.ts / tailscale.ts 가 맡습니다.
 */

export class TunnelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TunnelConfigError';
  }
}

export const TUNNEL_MODES: TunnelMode[] = ['quick', 'cloudflare-named', 'tailscale-funnel'];

export function isTunnelMode(value: unknown): value is TunnelMode {
  return value === 'quick' || value === 'cloudflare-named' || value === 'tailscale-funnel';
}

/** UI·트레이에 쓰는 짧은 이름 */
export function tunnelModeLabel(mode: TunnelMode): string {
  if (mode === 'cloudflare-named') return 'Cloudflare 고정';
  if (mode === 'tailscale-funnel') return 'Tailscale Funnel';
  return '빠른 임시';
}

/**
 * 사용자가 입력한 고정 주소를 정리합니다.
 * - 앞뒤·중간 공백 제거, `https://` 자동 보정, 경로·쿼리는 버리고 호스트만 사용
 * - 예: ` pc.example.com ` → `https://pc.example.com`
 */
export function normalizePublicUrl(input: string): string {
  const raw = String(input ?? '').replace(/\s+/g, '');
  if (!raw) throw new TunnelConfigError('고정 주소를 입력해 주세요. 예: https://pc.example.com');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new TunnelConfigError('주소 형식이 올바르지 않습니다. 예: https://pc.example.com');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TunnelConfigError('http(s) 주소만 쓸 수 있습니다. 예: https://pc.example.com');
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname.includes('.') || hostname.startsWith('.') || hostname.endsWith('.')) {
    throw new TunnelConfigError('도메인 형식이 아닙니다. 예: https://pc.example.com');
  }
  const port = url.port ? `:${url.port}` : '';
  return `https://${hostname}${port}`;
}

/**
 * Cloudflare 터널 토큰 검사. 토큰은 base64(JSON) 문자열이라 공백이 없습니다.
 * 값 자체는 오류 메시지에 담지 않습니다.
 */
export function validateTunnelToken(token: string): string {
  const value = String(token ?? '').trim();
  if (!value) {
    throw new TunnelConfigError('Cloudflare 터널 토큰이 비어 있습니다. Zero Trust > Networks > Tunnels 에서 토큰을 복사해 주세요.');
  }
  if (/\s/.test(value)) {
    throw new TunnelConfigError('터널 토큰에 공백이 있습니다. 복사한 값을 다시 확인해 주세요.');
  }
  if (value.length < 24) {
    throw new TunnelConfigError('터널 토큰이 너무 짧습니다. 토큰 전체를 복사했는지 확인해 주세요.');
  }
  if (!/^[A-Za-z0-9+/=_.-]+$/.test(value)) {
    throw new TunnelConfigError('터널 토큰에 쓸 수 없는 문자가 있습니다. 토큰 전체를 다시 복사해 주세요.');
  }
  return value;
}

/** 앞 4·뒤 4글자만 남기고 가립니다. 화면·로그·오류 메시지에 평문 토큰이 나가지 않게 할 때 씁니다. */
export function maskSecret(value: string, head = 4, tail = 4): string {
  if (!value) return '';
  if (value.length <= head + tail) return '••••••••';
  const hidden = Math.min(14, Math.max(4, value.length - head - tail));
  return `${value.slice(0, head)}${'•'.repeat(hidden)}${value.slice(-tail)}`;
}

/** 문자열 안에 섞여 나온 비밀값(터널 토큰 등)을 마스킹합니다. */
export function redactSecrets(text: string, secrets: Array<string | undefined | null>): string {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue;
    out = out.split(secret).join(maskSecret(secret));
  }
  return out;
}

export type TunnelProtocol = 'http2' | 'quic' | 'auto';

/**
 * Cloudflare Named Tunnel 실행 인자.
 * `cloudflared tunnel --protocol http2 run --token <TOKEN>` (프로토콜이 없으면 플래그 생략)
 * 토큰은 인자로만 전달하고 로그에는 남기지 않습니다.
 */
export function namedTunnelArgs(token: string, options: { protocol?: TunnelProtocol } = {}): string[] {
  const args = ['tunnel', '--no-autoupdate', '--loglevel', 'info'];
  if (options.protocol && options.protocol !== 'auto') args.push('--protocol', options.protocol);
  args.push('run', '--token', token);
  return args;
}

/** cloudflared 로그에서 Named Tunnel 연결 완료를 뜻하는 줄을 찾습니다. */
export function isNamedTunnelConnected(line: string): boolean {
  return /Registered tunnel connection|Connection [0-9a-f-]{8,} registered|connIndex=\d/i.test(line);
}

export interface TailscaleStatusInfo {
  backendState: string;
  loggedIn: boolean;
  online: boolean;
  dnsName?: string;
  publicUrl?: string;
  version?: string;
  error?: string;
}

/**
 * `tailscale status --json` 출력 파싱.
 * DNSName 은 보통 `pc.tailnet-xxxx.ts.net.` 처럼 끝에 점이 붙어 옵니다.
 */
export function parseTailscaleStatus(raw: string): TailscaleStatusInfo {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { backendState: '', loggedIn: false, online: false, error: 'tailscale status --json 출력을 읽지 못했습니다.' };
  }
  const root = (data ?? {}) as Record<string, unknown>;
  const self = (root.Self ?? {}) as Record<string, unknown>;
  const backendState = typeof root.BackendState === 'string' ? root.BackendState : '';
  const dnsRaw = typeof self.DNSName === 'string' ? self.DNSName : '';
  const dnsName = dnsRaw.replace(/\.+$/, '').toLowerCase();
  const version = typeof root.Version === 'string' ? root.Version : undefined;
  return {
    backendState,
    loggedIn: backendState === 'Running',
    online: self.Online === true,
    dnsName: dnsName || undefined,
    publicUrl: dnsName ? `https://${dnsName}` : undefined,
    version,
  };
}

/**
 * Funnel 을 여는 명령 후보 (앞에서부터 시도).
 * 최신 CLI 는 `http://127.0.0.1:<port>` 형식을, 구버전은 포트 숫자만 받습니다.
 */
export function tailscaleFunnelCommandCandidates(port: number): string[][] {
  return [
    ['funnel', '--bg', `http://127.0.0.1:${port}`],
    ['funnel', '--bg', String(port)],
  ];
}

/** Funnel 을 내리는 명령 후보 (앞에서부터 시도, 실패해도 다음 것을 시도). */
export function tailscaleFunnelOffCommandCandidates(): string[][] {
  return [
    ['funnel', '--bg', 'off'],
    ['funnel', 'reset'],
  ];
}

export const TAILSCALE_STATUS_ARGS = ['status', '--json'];

/** 설치·로그인 안내 (UI 에 그대로 보여줍니다) */
export const TAILSCALE_INSTALL_HINT = '"Tailscale 설치" 버튼 (또는 https://tailscale.com/download/windows)';
export const TAILSCALE_LOGIN_HINT = '"Tailscale 로그인" 버튼 (또는 tailscale up)';

export interface TunnelSettings {
  mode: TunnelMode;
  /** Cloudflare Named Tunnel 고정 주소 */
  publicUrl: string;
  http2: boolean;
}

export interface TunnelDraft {
  mode?: TunnelMode;
  publicUrl?: string;
  token?: string;
  clearToken?: boolean;
  http2?: boolean;
}

export interface ResolvedTunnelDraft {
  settings: TunnelSettings;
  /** 새로 저장할 토큰 (없으면 undefined → 기존 유지) */
  token?: string;
  clearToken: boolean;
}

/**
 * IPC 로 들어온 터널 설정을 검증해 다음 설정을 만듭니다.
 * - mode 만 바꾸는 요청(온보딩에서 방식 고르기)은 주소·토큰 없이도 통과합니다.
 * - publicUrl·token 이 들어오면 그때 검증합니다. 잘못되면 TunnelConfigError.
 */
export function resolveTunnelDraft(current: TunnelSettings, draft: TunnelDraft = {}): ResolvedTunnelDraft {
  const mode = draft.mode ?? current.mode;
  if (!isTunnelMode(mode)) throw new TunnelConfigError('지원하지 않는 터널 방식입니다.');

  const publicUrl = draft.publicUrl === undefined ? current.publicUrl : normalizePublicUrl(draft.publicUrl);
  const http2 = typeof draft.http2 === 'boolean' ? draft.http2 : current.http2;
  const token = draft.token && draft.token.trim() ? validateTunnelToken(draft.token) : undefined;

  return {
    settings: { mode, publicUrl, http2 },
    token,
    clearToken: draft.clearToken === true,
  };
}

/** 고정 터널을 시작할 수 있는 상태인지 확인 (시작 전 안내 메시지용) */
export interface FixedTunnelPrereq {
  ok: boolean;
  message?: string;
  publicUrl?: string;
}

export function checkNamedTunnelPrereq(settings: TunnelSettings, tokenSaved: boolean): FixedTunnelPrereq {
  if (!tokenSaved) {
    return { ok: false, message: 'Cloudflare 터널 토큰이 없습니다. 토큰을 먼저 저장해 주세요.' };
  }
  if (!settings.publicUrl) {
    return { ok: false, message: '고정 주소가 없습니다. 예: https://pc.example.com 을 먼저 저장해 주세요.' };
  }
  try {
    return { ok: true, publicUrl: normalizePublicUrl(settings.publicUrl) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '고정 주소가 올바르지 않습니다.' };
  }
}
