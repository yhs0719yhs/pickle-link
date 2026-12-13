import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TailscaleState } from '../src/shared/types';
import { readTailscaleStatus } from '../src/main/tailscale';
import {
  TAILSCALE_RETRY_DELAYS_MS,
  tailscaleRetryPlan,
  tailscaleStatusSettled,
  watchTailscaleStatus,
} from '../src/main/tailscale-watch';

const posix = process.platform !== 'win32';
let base: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-tswatch-'));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function shell(name: string, body: string): string {
  const file = path.join(base, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

function state(patch: Partial<TailscaleState> = {}): TailscaleState {
  return { installed: true, loggedIn: false, ...patch };
}

/**
 * v0.2.5 — 앱을 켠 직후 Windows 에서 tailscaled 가 늦게 올라오면
 * 한 번 읽은 "로그인 안 됨"이 그대로 굳어 새로고침을 눌러야 했습니다.
 * 결론이 날 때까지 다시 읽는 규칙과 그 루프를 검증합니다.
 */
describe('Tailscale 상태 재조회 판단', () => {
  it('로그인됨(Running)이면 더 읽지 않는다', () => {
    const running = state({ loggedIn: true, backendState: 'Running' });
    expect(tailscaleStatusSettled(running)).toBe(true);
    expect(tailscaleRetryPlan(running, 0)).toEqual({ retry: false, delayMs: 0, attempt: 0 });
  });

  it('설치되어 있지 않으면 다시 읽어도 그대로이므로 멈춘다', () => {
    expect(tailscaleStatusSettled({ installed: false, loggedIn: false })).toBe(true);
  });

  it('Starting·확인 중에는 다시 읽는다', () => {
    const starting = state({ backendState: 'Starting' });
    expect(tailscaleStatusSettled(starting)).toBe(false);
    expect(tailscaleRetryPlan(starting, 0)).toEqual({ retry: true, delayMs: TAILSCALE_RETRY_DELAYS_MS[0], attempt: 0 });
    expect(tailscaleRetryPlan(starting, 2)?.delayMs).toBe(TAILSCALE_RETRY_DELAYS_MS[2]);
  });

  it('명령이 실패했을 때(서비스 기동 중)도 다시 읽는다', () => {
    const failed = state({ error: 'Tailscale 서비스가 실행 중이 아닙니다.' });
    expect(tailscaleStatusSettled(failed)).toBe(false);
    expect(tailscaleRetryPlan(failed, 0).retry).toBe(true);
  });

  it('확실한 미로그인(NeedsLogin·NoState)이면 기다리지 않는다', () => {
    expect(tailscaleStatusSettled(state({ backendState: 'NeedsLogin' }))).toBe(true);
    expect(tailscaleStatusSettled(state({ backendState: 'NoState' }))).toBe(true);
    expect(tailscaleStatusSettled(state({ backendState: 'NeedsMachineAuth' }))).toBe(true);
  });

  it('횟수를 다 쓰면 멈춘다 (무한 재조회 금지)', () => {
    const delays = [10, 10];
    expect(tailscaleRetryPlan(state({ backendState: 'Starting' }), 2, delays).retry).toBe(false);
  });
});

describe('watchTailscaleStatus 루프', () => {
  it('Running 이 될 때까지 읽고 횟수를 보고한다', async () => {
    const sequence: TailscaleState[] = [
      state({ backendState: 'Starting' }),
      state({ backendState: 'Starting', error: 'Tailscale 서비스가 실행 중이 아닙니다.' }),
      state({ backendState: 'Running', loggedIn: true, dnsName: 'pc.tail.ts.net' }),
    ];
    let index = 0;
    const sleeps: number[] = [];
    const seen: string[] = [];
    const result = await watchTailscaleStatus({
      readStatus: async () => {
        const next = sequence[Math.min(index, sequence.length - 1)]!;
        index += 1;
        return next;
      },
      onState: (s) => seen.push(String(s.backendState)),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.settled).toBe(true);
    expect(result.state?.loggedIn).toBe(true);
    expect(result.attempts).toBe(3);
    expect(seen).toEqual(['Starting', 'Starting', 'Running']);
    expect(sleeps).toHaveLength(2);
  });

  it('shouldStop 이면 바로 그만둔다', async () => {
    let reads = 0;
    const result = await watchTailscaleStatus({
      readStatus: async () => {
        reads += 1;
        return state({ backendState: 'Starting' });
      },
      shouldStop: () => reads >= 1,
      sleep: async () => undefined,
    });
    expect(result.stopped).toBe(true);
    expect(result.attempts).toBe(1);
  });

  it('끝까지 결론이 나지 않으면 settled=false 로 돌려준다', async () => {
    const result = await watchTailscaleStatus({
      readStatus: async () => state({ backendState: 'Starting' }),
      delays: [1, 1],
      maxAttempts: 3,
      sleep: async () => undefined,
    });
    expect(result.settled).toBe(false);
    expect(result.attempts).toBe(3);
  });
});

describe.runIf(posix)('tailscale CLI 를 실제로 다시 읽기', () => {
  it('처음 두 번은 Starting, 세 번째에 Running 이면 로그인됨을 잡는다', async () => {
    const counter = path.join(base, 'count');
    const file = shell(
      'tailscale',
      [
        `counter="${counter}"`,
        'n=$(cat "$counter" 2>/dev/null || echo 0)',
        'n=$((n+1))',
        'echo "$n" > "$counter"',
        'if [ "$n" -lt 3 ]; then',
        '  echo \'{"BackendState":"Starting","Self":{}}\'',
        '  exit 0',
        'fi',
        'echo \'{"BackendState":"Running","Self":{"DNSName":"pc-demo.tail1234.ts.net.","Online":true}}\'',
        'exit 0',
      ].join('\n'),
    );

    const backendStates: string[] = [];
    const result = await watchTailscaleStatus({
      readStatus: () => readTailscaleStatus(file, 5_000),
      onState: (s) => backendStates.push(String(s.backendState)),
      delays: [20, 20, 20],
    });

    expect(backendStates).toEqual(['Starting', 'Starting', 'Running']);
    expect(result.state?.loggedIn).toBe(true);
    expect(result.state?.publicUrl).toBe('https://pc-demo.tail1234.ts.net');
  });

  it('서비스가 아직 없어 명령이 실패해도 잠시 뒤 다시 읽어 복구한다', async () => {
    const counter = path.join(base, 'count2');
    const file = shell(
      'tailscale',
      [
        `counter="${counter}"`,
        'n=$(cat "$counter" 2>/dev/null || echo 0)',
        'n=$((n+1))',
        'echo "$n" > "$counter"',
        'if [ "$n" -lt 2 ]; then',
        '  echo "failed to connect to local tailscaled" 1>&2',
        '  exit 1',
        'fi',
        'echo \'{"BackendState":"Running","Self":{"DNSName":"pc-demo.tail1234.ts.net."}}\'',
        'exit 0',
      ].join('\n'),
    );

    const first = await readTailscaleStatus(file, 5_000);
    expect(first.loggedIn).toBe(false);
    expect(first.error).toBeTruthy();

    const watched = await watchTailscaleStatus({
      readStatus: () => readTailscaleStatus(file, 5_000),
      delays: [10, 10],
    });
    expect(watched.state?.loggedIn).toBe(true);
    expect(watched.state?.error).toBeUndefined();
  });

  it('로그인 전(NeedsLogin)이면 한 번만 읽고 끝낸다', async () => {
    const log = path.join(base, 'calls');
    const file = shell(
      'tailscale',
      ['echo x >> "' + log + '"', 'echo \'{"BackendState":"NeedsLogin","Self":{}}\'', 'exit 0'].join('\n'),
    );

    const result = await watchTailscaleStatus({
      readStatus: () => readTailscaleStatus(file, 5_000),
      delays: [10, 10],
    });
    expect(result.attempts).toBe(1);
    expect(result.settled).toBe(true);
    expect(result.state?.loggedIn).toBe(false);
    expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
  });
});
