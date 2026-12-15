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

/**
 * 부팅 직후 Tailscale 을 기다리는 시간 (v0.2.6).
 *
 * PC 를 처음 켜면 `tailscaled` 서비스가 늦게 올라오고, 그 사이 `tailscale status` 는
 * 실패하거나 `NoState`(서비스 미기동)를 돌려줍니다. v0.2.5 는 40여 초만 기다려
 * "미로그인"으로 굴거나 Funnel 자동 시작을 건너뛰었습니다. 이제는 **최대 5분**까지
 * 백오프로 다시 보면서, Tailscale 이 올라와 Running(로그인됨)이 되면 바로 터널을 켭니다.
 */
export const BOOT_TAILSCALE_WINDOW_MS = 5 * 60_000;

/** 부팅 직후 재조회 간격 — 1초에서 30초까지 늘어나며 합이 5분 남짓입니다. */
export const BOOT_TAILSCALE_DELAYS_MS = [
  1_000, 2_000, 2_000, 3_000, 4_000, 5_000, 5_000, 8_000, 10_000, 10_000, 15_000, 15_000, 20_000, 20_000, 30_000,
  30_000, 30_000, 30_000, 30_000, 30_000,
];

/**
 * 부팅 직후 "서비스가 아직 안 떴을 수 있는" 유예 시간.
 * 이 안에서는 `NoState`·`NeedsLogin` 도 기다리고, 넘기면 그때는 정말 로그인 전으로 봅니다.
 */
export const BOOT_TAILSCALE_GRACE_MS = 60_000;

export type BootWaitDecision = 'ready' | 'keep-waiting' | 'give-up';

/**
 * 부팅 대기 중 이번 읽기 결과로 무엇을 할지 판단합니다.
 *  - 로그인됨(Running) → ready
 *  - 설치 안 됨 → give-up (기다려도 달라지지 않음)
 *  - 유예(기본 60초) 안의 NoState·NeedsLogin → keep-waiting (서비스 기동 중일 수 있음)
 *  - 유예를 넘긴 확실한 미로그인 → give-up (로그인 안내를 보여줌)
 *  - 그 밖의 Starting·서비스 오류·파싱 실패 → keep-waiting (5분까지)
 */
export function tailscaleBootWaitDecision(
  state: TailscaleState | null | undefined,
  elapsedMs: number,
  options: { windowMs?: number; graceMs?: number } = {},
): BootWaitDecision {
  const windowMs = options.windowMs ?? BOOT_TAILSCALE_WINDOW_MS;
  const graceMs = options.graceMs ?? BOOT_TAILSCALE_GRACE_MS;
  if (state?.loggedIn) return 'ready';
  if (!state || state.installed === false) return 'give-up';
  if (elapsedMs >= windowMs) return 'give-up';
  const backend = String(state.backendState ?? '').toLowerCase();
  const definitiveMiss = backend === 'needslogin' || backend === 'nostate' || backend === 'needsmachineauth';
  if (definitiveMiss && elapsedMs >= graceMs) return 'give-up';
  return 'keep-waiting';
}

export interface WaitForTailscaleReadyOptions {
  readStatus: () => Promise<TailscaleState>;
  onState?: (state: TailscaleState, attempt: number) => void;
  /** true 를 돌려주면 기다리기를 그만둡니다(로그인 진행 중 등). */
  shouldStop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** 재조회 간격(ms). 기본 BOOT_TAILSCALE_DELAYS_MS */
  delays?: number[];
  /** 최대 기다리는 시간(ms). 기본 BOOT_TAILSCALE_WINDOW_MS */
  windowMs?: number;
  /** NoState·NeedsLogin 도 기다려 주는 초반 유예(ms). 기본 BOOT_TAILSCALE_GRACE_MS */
  graceMs?: number;
  /** 시간 측정 (테스트에서 갈아끼움) */
  now?: () => number;
}

export interface WaitForTailscaleReadyResult {
  state?: TailscaleState;
  attempts: number;
  /** 로그인됨을 확인했는지 */
  ready: boolean;
  /** shouldStop 으로 중간에 그만뒀는지 */
  stopped: boolean;
  elapsedMs: number;
}

/**
 * 부팅 직후 Tailscale 이 준비될 때까지(로그인됨) 기다립니다.
 * 서비스가 늦게 올라오는 경우를 위해 최대 windowMs 동안 백오프로 다시 읽습니다.
 */
export async function waitForTailscaleReady(
  options: WaitForTailscaleReadyOptions,
): Promise<WaitForTailscaleReadyResult> {
  const delays = options.delays ?? BOOT_TAILSCALE_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const windowMs = options.windowMs ?? BOOT_TAILSCALE_WINDOW_MS;
  const started = now();
  // 시계가 멈춘 환경(테스트)에서도 무한 반복하지 않도록 횟수 상한을 둡니다.
  const maxAttempts = Math.max(2, delays.length * 2 + 4);
  let state: TailscaleState | undefined;
  let attempts = 0;

  for (;;) {
    if (options.shouldStop?.()) {
      return { state, attempts, ready: false, stopped: true, elapsedMs: now() - started };
    }
    if (attempts >= maxAttempts) {
      return { state, attempts, ready: false, stopped: false, elapsedMs: now() - started };
    }
    attempts += 1;
    state = await options.readStatus();
    const elapsedMs = now() - started;
    options.onState?.(state, attempts);
    const decision = tailscaleBootWaitDecision(state, elapsedMs, {
      windowMs,
      graceMs: options.graceMs,
    });
    if (decision === 'ready') return { state, attempts, ready: true, stopped: false, elapsedMs };
    if (decision === 'give-up') return { state, attempts, ready: false, stopped: false, elapsedMs };

    const delay = delays[Math.min(attempts - 1, delays.length - 1)] ?? 0;
    const remaining = windowMs - (now() - started);
    await sleep(Math.max(0, Math.min(delay, Math.max(remaining, 0))));
  }
}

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
