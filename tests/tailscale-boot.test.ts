import { describe, expect, it } from 'vitest';
import type { TailscaleState } from '../src/shared/types';
import {
  BOOT_TAILSCALE_DELAYS_MS,
  BOOT_TAILSCALE_GRACE_MS,
  BOOT_TAILSCALE_WINDOW_MS,
  tailscaleBootWaitDecision,
  waitForTailscaleReady,
} from '../src/main/tailscale-watch';
import {
  AUTOSTART_RETRY_DELAYS_MS,
  autoStartRetryPlan,
  planAutoStartAfterWait,
  tailscaleBootTimeoutNotice,
} from '../src/main/tunnel-autostart';

/**
 * v0.2.6 — "처음에 컴퓨터 키면 바로 테일스케일이 켜지는 게 아니라서,
 * 조금 있다 확인 후 자동으로 켜지는 것까지".
 *
 * PC 를 켠 직후 tailscaled 서비스가 늦게 올라와도, 몇 분 동안 백오프로 다시 확인하다가
 * Running(로그인됨)이 되면 터널을 자동으로 켭니다.
 */

function state(patch: Partial<TailscaleState> = {}): TailscaleState {
  return { installed: true, loggedIn: false, ...patch };
}

/** 가짜 시계: sleep 이 시간을 실제로 흘려보내 무한 반복 없이 결정을 검증합니다. */
function fakeClock() {
  let now = 0;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
    get elapsed() {
      return now;
    },
  };
}

describe('부팅 직후 대기 판단', () => {
  it('로그인됨(Running)이면 바로 ready', () => {
    expect(tailscaleBootWaitDecision(state({ loggedIn: true, backendState: 'Running' }), 0)).toBe('ready');
  });

  it('설치되지 않았으면 기다리지 않는다', () => {
    expect(tailscaleBootWaitDecision({ installed: false, loggedIn: false }, 0)).toBe('give-up');
  });

  it('서비스가 아직 없어 명령이 실패하면 계속 기다린다 (5분까지)', () => {
    const failed = state({ error: 'failed to connect to local tailscaled' });
    expect(tailscaleBootWaitDecision(failed, 0)).toBe('keep-waiting');
    expect(tailscaleBootWaitDecision(failed, BOOT_TAILSCALE_WINDOW_MS - 1)).toBe('keep-waiting');
    expect(tailscaleBootWaitDecision(failed, BOOT_TAILSCALE_WINDOW_MS)).toBe('give-up');
  });

  it('Starting 은 계속 기다린다', () => {
    expect(tailscaleBootWaitDecision(state({ backendState: 'Starting' }), 10_000)).toBe('keep-waiting');
  });

  it('NoState(서비스 기동 중)는 유예 시간까지 기다린다', () => {
    const noState = state({ backendState: 'NoState' });
    expect(tailscaleBootWaitDecision(noState, 0)).toBe('keep-waiting');
    expect(tailscaleBootWaitDecision(noState, BOOT_TAILSCALE_GRACE_MS - 1)).toBe('keep-waiting');
    expect(tailscaleBootWaitDecision(noState, BOOT_TAILSCALE_GRACE_MS)).toBe('give-up');
  });

  it('정말 로그인 전(NeedsLogin)이면 유예 뒤에는 포기하고 안내로 넘긴다', () => {
    const needsLogin = state({ backendState: 'NeedsLogin' });
    expect(tailscaleBootWaitDecision(needsLogin, 5_000)).toBe('keep-waiting');
    expect(tailscaleBootWaitDecision(needsLogin, BOOT_TAILSCALE_GRACE_MS)).toBe('give-up');
  });
});

describe('waitForTailscaleReady', () => {
  it('서비스가 늦게 올라와도 Running 을 잡고 ready 로 끝난다', async () => {
    const sequence: TailscaleState[] = [
      state({ error: 'failed to connect to local tailscaled' }),
      state({ error: 'failed to connect to local tailscaled' }),
      state({ backendState: 'Starting' }),
      state({ backendState: 'Running', loggedIn: true, publicUrl: 'https://pc-demo.tail1234.ts.net' }),
    ];
    const clock = fakeClock();
    let index = 0;
    const result = await waitForTailscaleReady({
      readStatus: async () => sequence[Math.min(index++, sequence.length - 1)]!,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.ready).toBe(true);
    expect(result.stopped).toBe(false);
    expect(result.attempts).toBe(4);
    expect(result.state?.loggedIn).toBe(true);
    // 앞의 세 번은 기본 백오프 간격으로 기다린다
    expect(clock.sleeps.slice(0, 3)).toEqual(BOOT_TAILSCALE_DELAYS_MS.slice(0, 3));
  });

  it('첫 읽기부터 로그인됨이면 한 번만 읽는다', async () => {
    const clock = fakeClock();
    const result = await waitForTailscaleReady({
      readStatus: async () => state({ loggedIn: true, backendState: 'Running' }),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.ready).toBe(true);
    expect(result.attempts).toBe(1);
    expect(clock.sleeps).toHaveLength(0);
  });

  it('계속 실패하면 창(5분)을 넘겨 포기하고, 마지막 상태를 돌려준다', async () => {
    const clock = fakeClock();
    let reads = 0;
    const result = await waitForTailscaleReady({
      readStatus: async () => {
        reads += 1;
        return state({ error: 'Tailscale 서비스가 실행 중이 아닙니다.' });
      },
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.ready).toBe(false);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(BOOT_TAILSCALE_WINDOW_MS);
    expect(reads).toBeGreaterThan(3);
    expect(result.state?.error).toContain('서비스');
  });

  it('미로그인 확정(NeedsLogin)이 유예를 넘기면 길게 붙잡지 않는다', async () => {
    const clock = fakeClock();
    const result = await waitForTailscaleReady({
      readStatus: async () => state({ backendState: 'NeedsLogin' }),
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.ready).toBe(false);
    expect(result.elapsedMs).toBeLessThan(BOOT_TAILSCALE_WINDOW_MS);
  });

  it('로그인이 시작되면(shouldStop) 기다리기를 멈춘다', async () => {
    const clock = fakeClock();
    let reads = 0;
    const result = await waitForTailscaleReady({
      readStatus: async () => {
        reads += 1;
        return state({ backendState: 'Starting' });
      },
      shouldStop: () => reads >= 2,
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result.stopped).toBe(true);
    expect(result.ready).toBe(false);
    expect(reads).toBe(2);
  });

  it('창을 좁히면 그만큼만 기다린다 (테스트·설정용)', async () => {
    const clock = fakeClock();
    const result = await waitForTailscaleReady({
      readStatus: async () => state({ backendState: 'Starting' }),
      sleep: clock.sleep,
      now: clock.now,
      windowMs: 5_000,
    });
    expect(result.ready).toBe(false);
    expect(result.elapsedMs).toBeLessThan(7_000);
  });
});

describe('기다린 뒤 자동 시작 판단', () => {
  it('기다리는 동안 설정이 꺼졌으면 켜지 않는다', () => {
    expect(planAutoStartAfterWait({ enabled: false, alreadyRunning: false, loggedIn: true })).toEqual({ start: false });
  });

  it('이미 터널이 켜져 있으면 다시 켜지 않는다', () => {
    expect(planAutoStartAfterWait({ enabled: true, alreadyRunning: true, loggedIn: true })).toEqual({ start: false });
  });

  it('Tailscale 이 로그인되면 그때 터널을 켠다', () => {
    expect(planAutoStartAfterWait({ enabled: true, alreadyRunning: false, loggedIn: true })).toEqual({ start: true });
  });

  it('끝내 준비되지 않으면 몇 분 기다렸는지 알려준다', () => {
    const plan = planAutoStartAfterWait({
      enabled: true,
      alreadyRunning: false,
      loggedIn: false,
      state: state({ error: 'Tailscale 서비스가 실행 중이 아닙니다.' }),
      waitedMinutes: 5,
    });
    expect(plan.start).toBe(false);
    if (plan.start === false) {
      expect(plan.notice).toContain('5분');
      expect(plan.notice).toContain('Funnel');
    }
  });

  it('미로그인이면 로그인 안내를 그대로 보여준다', () => {
    const notice = tailscaleBootTimeoutNotice(state({ backendState: 'NeedsLogin' }), 5);
    expect(notice).toContain('로그인');
    expect(tailscaleBootTimeoutNotice(state({ loggedIn: true }))).toBe('');
  });
});

describe('자동 시작 재시도', () => {
  it('부팅 직후 실패는 몇 번 다시 시도하고, 횟수를 다 쓰면 멈춘다', () => {
    expect(autoStartRetryPlan(0)).toEqual({ retry: true, delayMs: AUTOSTART_RETRY_DELAYS_MS[0] });
    expect(autoStartRetryPlan(1)).toEqual({ retry: true, delayMs: AUTOSTART_RETRY_DELAYS_MS[1] });
    expect(autoStartRetryPlan(2)).toEqual({ retry: true, delayMs: AUTOSTART_RETRY_DELAYS_MS[2] });
    expect(autoStartRetryPlan(3)).toEqual({ retry: false, delayMs: 0 });
    expect(autoStartRetryPlan(-1)).toEqual({ retry: false, delayMs: 0 });
  });
});
