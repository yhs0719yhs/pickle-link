import type { TailscaleState, TunnelMode } from '../shared/types.js';
import { tunnelModeLabel, checkNamedTunnelPrereq } from './tunnel-modes.js';

/**
 * "앱 실행 시 터널 자동 시작" 판단 (v0.2.5).
 *
 * 앱이 켜질 때 선택된 터널 방식이 실제로 열 수 있는 상태인지 먼저 따져 보고,
 * 열 수 있으면 시작, Tailscale 서비스가 아직 준비 중이면 잠깐 기다렸다가 시작,
 * 준비물(cloudflared·터널 토큰·로그인)이 없으면 조용히 건너뛰고 안내만 남깁니다.
 * (실행 자체는 index.ts 가 하고, 여기서는 Electron 없이 테스트할 수 있게 판단만 합니다.)
 */

export interface AutoStartTunnelInput {
  /** 사용자가 켠 설정값 */
  enabled: boolean;
  mode: TunnelMode;
  /** 로컬 서버(브리지)가 떠 있어야 터널을 열 수 있습니다. */
  bridgeRunning: boolean;
  cloudflaredFound: boolean;
  cloudflareTokenSaved: boolean;
  cloudflarePublicUrl: string;
  tailscale?: Partial<TailscaleState> | null;
}

export type AutoStartTunnelPlan =
  | { action: 'start'; message: string }
  | { action: 'wait-tailscale'; message: string }
  | { action: 'skip'; notice?: string };

const CLOUDFLARED_MISSING =
  '앱 실행 시 자동 시작: cloudflared가 없어 터널을 열지 않았습니다. 연결 탭에서 "cloudflared 설치"를 한 번 누르면 다음 실행부터 자동으로 켜집니다.';

export function planAutoStart(input: AutoStartTunnelInput): AutoStartTunnelPlan {
  if (!input.enabled) return { action: 'skip' };

  const modeLabel = tunnelModeLabel(input.mode);

  if (!input.bridgeRunning) {
    return {
      action: 'skip',
      notice: `앱 실행 시 자동 시작: 로컬 서버가 아직 준비되지 않아 ${modeLabel} 터널을 열지 않았습니다. 연결 탭에서 터널 시작을 눌러 주세요.`,
    };
  }

  if (input.mode === 'cloudflare-named') {
    const prereq = checkNamedTunnelPrereq(
      { mode: input.mode, publicUrl: input.cloudflarePublicUrl, http2: false },
      input.cloudflareTokenSaved,
    );
    if (!prereq.ok) {
      return {
        action: 'skip',
        notice: `앱 실행 시 자동 시작: ${prereq.message ?? 'Cloudflare 고정 터널 설정이 필요합니다.'}`,
      };
    }
    return { action: 'start', message: `앱 실행 시 ${modeLabel} 터널을 자동으로 연결합니다.` };
  }

  if (input.mode === 'tailscale-funnel') {
    if (!input.tailscale?.installed) {
      return {
        action: 'skip',
        notice:
          '앱 실행 시 자동 시작: Tailscale이 설치되어 있지 않아 Funnel을 열지 않았습니다. 연결 탭의 "Tailscale 설치"를 먼저 눌러 주세요.',
      };
    }
    if (input.tailscale.loggedIn) {
      return { action: 'start', message: `앱 실행 시 ${modeLabel} 터널을 자동으로 연결합니다.` };
    }
    return {
      action: 'wait-tailscale',
      message: 'Tailscale 서비스가 준비되는 대로 Funnel을 자동으로 연결합니다.',
    };
  }

  if (!input.cloudflaredFound) return { action: 'skip', notice: CLOUDFLARED_MISSING };
  return { action: 'start', message: `앱 실행 시 ${modeLabel} 터널을 자동으로 연결합니다.` };
}

/** 자동 시작을 기다리는 동안 Tailscale 이 준비되지 않았을 때 보여줄 안내 (오류 팝업 대신). */
export function tailscaleAutoStartNotice(state?: Partial<TailscaleState> | null): string {
  if (!state?.installed) {
    return '앱 실행 시 자동 시작: Tailscale이 설치되어 있지 않아 Funnel을 열지 않았습니다.';
  }
  const backend = String(state.backendState ?? '').toLowerCase();
  if (backend === 'needslogin' || backend === 'nostate') {
    return '앱 실행 시 자동 시작: Tailscale에 로그인되어 있지 않아 Funnel을 열지 않았습니다. 연결 탭의 "Tailscale 로그인"을 눌러 주세요.';
  }
  if (backend === 'needsmachineauth') {
    return '앱 실행 시 자동 시작: 이 기기가 tailnet 관리자 승인을 기다리는 중이라 Funnel을 열지 않았습니다.';
  }
  if (state.error) {
    return `앱 실행 시 자동 시작: Tailscale 상태를 확인하지 못해 Funnel을 열지 않았습니다. ${state.error}`;
  }
  return '앱 실행 시 자동 시작: Tailscale이 아직 준비되지 않아 Funnel을 열지 않았습니다. 연결 탭에서 상태를 확인해 주세요.';
}

/**
 * 부팅 직후 Tailscale 을 오래 기다렸는데도 연결되지 않았을 때의 안내 (v0.2.6).
 * "조금 있다 확인해서 자동으로 켜기"를 위해 기다린 시간을 그대로 보여줍니다.
 */
export function tailscaleBootTimeoutNotice(state?: Partial<TailscaleState> | null, waitedMinutes = 5): string {
  if (state?.loggedIn) return '';
  if (!state?.installed) return tailscaleAutoStartNotice(state);
  const backend = String(state?.backendState ?? '').toLowerCase();
  if (backend === 'needslogin' || backend === 'nostate' || backend === 'needsmachineauth') {
    return tailscaleAutoStartNotice(state);
  }
  return `앱 실행 시 자동 시작: ${waitedMinutes}분 동안 Tailscale이 올라오기를 기다렸지만 연결되지 않아 Funnel을 열지 않았습니다. 연결 탭에서 상태를 확인하거나 "Tailscale 로그인"을 눌러 주세요.`;
}

/** 기다린 뒤 터널을 열지 판단합니다 (v0.2.6) — 기다리는 동안 설정이 꺼졌거나 터널이 이미 켜졌을 수 있습니다. */
export interface AfterWaitInput {
  enabled: boolean;
  alreadyRunning: boolean;
  loggedIn: boolean;
  state?: Partial<TailscaleState> | null;
  waitedMinutes?: number;
}

export type AfterWaitPlan = { start: true } | { start: false; notice?: string };

export function planAutoStartAfterWait(input: AfterWaitInput): AfterWaitPlan {
  if (!input.enabled) return { start: false };
  if (input.alreadyRunning) return { start: false };
  if (input.loggedIn) return { start: true };
  return { start: false, notice: tailscaleBootTimeoutNotice(input.state, input.waitedMinutes) };
}

/**
 * 자동 시작 실패 시 재시도 간격 (v0.2.6).
 * 부팅 직후엔 `tailscale funnel` 명령이 서비스 준비 직후라 잠깐 실패할 수 있습니다.
 */
export const AUTOSTART_RETRY_DELAYS_MS = [5_000, 15_000, 30_000];

/** 재시도 계획: 실패한 횟수(0부터)와 안내를 봅니다. */
export function autoStartRetryPlan(
  attempt: number,
  delays: number[] = AUTOSTART_RETRY_DELAYS_MS,
): { retry: boolean; delayMs: number } {
  if (attempt < 0 || attempt >= delays.length) return { retry: false, delayMs: 0 };
  return { retry: true, delayMs: delays[attempt] ?? 0 };
}
