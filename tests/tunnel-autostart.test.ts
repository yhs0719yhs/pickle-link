import { describe, expect, it } from 'vitest';
import { planAutoStart, tailscaleAutoStartNotice, type AutoStartTunnelInput } from '../src/main/tunnel-autostart';

function input(patch: Partial<AutoStartTunnelInput> = {}): AutoStartTunnelInput {
  return {
    enabled: true,
    mode: 'quick',
    bridgeRunning: true,
    cloudflaredFound: true,
    cloudflareTokenSaved: false,
    cloudflarePublicUrl: '',
    tailscale: { installed: false, loggedIn: false },
    ...patch,
  };
}

/**
 * v0.2.5 — "앱 실행 시 터널 자동 시작".
 * 방식별로 시작 / Tailscale 준비 대기 / 건너뛰기(안내)를 정확히 고르는지 확인합니다.
 */
describe('자동 시작 판단', () => {
  it('설정이 꺼져 있으면 아무것도 하지 않는다', () => {
    expect(planAutoStart(input({ enabled: false }))).toEqual({ action: 'skip' });
  });

  it('로컬 서버가 아직 안 떴으면 시작하지 않고 안내만 남긴다', () => {
    const plan = planAutoStart(input({ bridgeRunning: false }));
    expect(plan.action).toBe('skip');
    if (plan.action === 'skip') expect(plan.notice).toContain('로컬 서버');
  });

  it('빠른 임시 터널은 cloudflared 만 있으면 바로 시작한다', () => {
    expect(planAutoStart(input({ mode: 'quick' }))).toEqual({
      action: 'start',
      message: '앱 실행 시 빠른 임시 터널을 자동으로 연결합니다.',
    });
  });

  it('cloudflared 가 없으면 설치를 안내하고 건너뛴다', () => {
    const plan = planAutoStart(input({ mode: 'quick', cloudflaredFound: false }));
    expect(plan.action).toBe('skip');
    if (plan.action === 'skip') expect(plan.notice).toContain('cloudflared');
  });

  it('Cloudflare 고정은 토큰·주소가 모두 있어야 시작한다', () => {
    const missingToken = planAutoStart(input({ mode: 'cloudflare-named', cloudflarePublicUrl: 'https://pc.example.com' }));
    expect(missingToken.action).toBe('skip');
    if (missingToken.action === 'skip') expect(missingToken.notice).toContain('토큰');

    const missingUrl = planAutoStart(input({ mode: 'cloudflare-named', cloudflareTokenSaved: true }));
    expect(missingUrl.action).toBe('skip');
    if (missingUrl.action === 'skip') expect(missingUrl.notice).toContain('주소');

    expect(
      planAutoStart(
        input({ mode: 'cloudflare-named', cloudflareTokenSaved: true, cloudflarePublicUrl: 'https://pc.example.com' }),
      ).action,
    ).toBe('start');
  });

  it('Tailscale 이 없으면 건너뛰고, 로그인 전이면 준비되기를 기다린다', () => {
    const notInstalled = planAutoStart(input({ mode: 'tailscale-funnel', tailscale: { installed: false, loggedIn: false } }));
    expect(notInstalled.action).toBe('skip');
    if (notInstalled.action === 'skip') expect(notInstalled.notice).toContain('Tailscale');

    const needsLogin = planAutoStart(input({ mode: 'tailscale-funnel', tailscale: { installed: true, loggedIn: false } }));
    expect(needsLogin.action).toBe('wait-tailscale');

    const ready = planAutoStart(input({ mode: 'tailscale-funnel', tailscale: { installed: true, loggedIn: true } }));
    expect(ready.action).toBe('start');
  });
});

describe('자동 시작이 미뤄졌을 때의 안내', () => {
  it('미설치·미로그인·서비스 오류를 각각 알려준다', () => {
    expect(tailscaleAutoStartNotice({ installed: false })).toContain('설치');
    expect(tailscaleAutoStartNotice({ installed: true, loggedIn: false, backendState: 'NeedsLogin' })).toContain('로그인');
    expect(tailscaleAutoStartNotice({ installed: true, backendState: 'NeedsMachineAuth' })).toContain('승인');
    expect(
      tailscaleAutoStartNotice({ installed: true, loggedIn: false, error: 'Tailscale 서비스가 실행 중이 아닙니다.' }),
    ).toContain('Tailscale 서비스');
  });

  it('안내는 오류 팝업이 아니라 화면에 붙는 한 줄이다 (줄바꿈 없음)', () => {
    const notice = tailscaleAutoStartNotice({ installed: true, backendState: 'Starting' });
    expect(notice).toContain('자동 시작');
    expect(notice).not.toContain('\n');
  });
});
