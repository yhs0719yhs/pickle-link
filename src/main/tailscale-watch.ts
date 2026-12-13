import type { TailscaleState } from '../shared/types.js';

/**
 * Tailscale 상태 자동 재조회 (v0.2.5).
 *
 * Windows 는 로그인 직후 tailscaled 서비스가 늦게 올라오거나 `BackendState: "Starting"` 을
 * 잠깐 돌려줍니다. v0.2.4 는 앱을 켤 때 한 번만 읽어서, 그 순간이 걸리면 사용자가
 * "상태 새로고침"을 누르기 전까지 계속 "로그인 안 됨"으로 보였습니다.
 * 여기서는 아직 결론이 나지 않은 상태(Starting·서비스 준비 중·출력 파싱 실패)면
 * 짧은 간격으로 몇 번 더 읽고, Running(로그인됨)이나 확실한 미로그인(NeedsLogin·NoState)이
 * 되면 바로 멈춥니다.
 */

/** 더 읽어도 결과가 달라지지 않는 확정 상태인지 */
export function tailscaleStatusSettled(state: TailscaleState | null | undefined): boolean {
  if (!state) return false;
  // 설치되어 있지 않으면 다시 읽어도 그대로입니다.
  if (!state.installed) return true;
  // BackendState 가 Running = 로그인 완료.
  if (state.loggedIn) return true;
  // 명령 자체가 실패했으면(서비스 기동 중 등) 잠시 뒤 다시 읽을 가치가 있습니다.
  if (state.error) return false;
  const backend = String(state.backendState ?? '').toLowerCase();
  if (backend === 'needslogin' || backend === 'nostate' || backend === 'needsmachineauth') return true;
  return false;
}

/** 재조회 간격 (앞에서부터 차례로 사용, 마지막 값은 계속 반복) */
export const TAILSCALE_RETRY_DELAYS_MS = [600, 1_200, 2_000, 3_000, 5_000, 5_000, 8_000, 8_000, 8_000];

export interface TailscaleRetryPlan {
  retry: boolean;
  delayMs: number;
  attempt: number;
}

/** attempt(0부터) 번째 읽기 결과로 다음 재조회를 할지 정합니다. */
export function tailscaleRetryPlan(
  state: TailscaleState | null | undefined,
  attempt: number,
  delays: number[] = TAILSCALE_RETRY_DELAYS_MS,
): TailscaleRetryPlan {
  if (tailscaleStatusSettled(state)) return { retry: false, delayMs: 0, attempt };
  if (delays.length === 0 || attempt >= delays.length) return { retry: false, delayMs: 0, attempt };
  const delayMs = delays[Math.min(Math.max(0, attempt), delays.length - 1)] ?? 0;
  return { retry: true, delayMs, attempt };
}

export interface WatchTailscaleOptions {
  readStatus: () => Promise<TailscaleState>;
  onState?: (state: TailscaleState, attempt: number) => void;
  /** true 를 돌려주면 기다리기를 그만둡니다(로그인 진행 중 등). */
  shouldStop?: () => boolean;
  /** 테스트에서 시간을 줄이기 위해 갈아끼울 수 있습니다. */
  sleep?: (ms: number) => Promise<void>;
  /** 재조회 간격(ms). 기본 TAILSCALE_RETRY_DELAYS_MS */
  delays?: number[];
  /** 최대 읽기 횟수(첫 읽기 포함). 기본 delays.length + 1 */
  maxAttempts?: number;
}

export interface WatchTailscaleResult {
  state?: TailscaleState;
  attempts: number;
  /** 확정 상태(Running 또는 확실한 미로그인/미설치)에 도달했는지 */
  settled: boolean;
  /** shouldStop 으로 그만뒀는지 */
  stopped: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 상태를 읽고, 결론이 날 때까지(또는 횟수를 다 쓸 때까지) 짧게 다시 읽습니다. */
export async function watchTailscaleStatus(options: WatchTailscaleOptions): Promise<WatchTailscaleResult> {
  const delays = options.delays ?? TAILSCALE_RETRY_DELAYS_MS;
  const maxAttempts = Math.max(1, options.maxAttempts ?? delays.length + 1);
  const sleep = options.sleep ?? defaultSleep;
  let state: TailscaleState | undefined;
  let attempts = 0;

  while (attempts < maxAttempts) {
    if (options.shouldStop?.()) return { state, attempts, settled: false, stopped: true };
    attempts += 1;
    state = await options.readStatus();
    options.onState?.(state, attempts);
    if (tailscaleStatusSettled(state)) return { state, attempts, settled: true, stopped: false };
    if (attempts >= maxAttempts) break;
    const delay = delays[Math.min(attempts - 1, delays.length - 1)] ?? 0;
    await sleep(delay);
  }

  return { state, attempts, settled: false, stopped: false };
}
