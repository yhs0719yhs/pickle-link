import { describe, expect, it, beforeAll } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppState } from '../src/shared/types';

/**
 * 렌더러 스모크 테스트 — 실제 Dashboard/Onboarding 컴포넌트를 문자열로 그려
 * 상태 필드가 늘어나도(예: autoStartTunnel·tailscale.checking·tunnel.notice) 화면이
 * 깨지지 않는지 확인합니다. Electron 없이 도는 node 환경이라 window 브리지는 목업입니다.
 */

beforeAll(() => {
  // preload 브리지가 없으면 api.ts 가 목업으로 대체합니다. 컴포넌트가 참조하는 window 만 흉내 냅니다.
  (globalThis as unknown as { window: unknown }).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
});

function baseState(patch: Partial<AppState> = {}): AppState {
  return {
    deviceName: 'DESKTOP-DEMO',
    version: '0.2.5',
    platform: 'win32',
    server: {
      running: true,
      port: 4587,
      localUrl: 'http://127.0.0.1:4587',
      token: 'pk_mock_token_for_preview_only_1234567890',
      tokenCreatedAt: Date.now(),
      startedAt: Date.now() - 60_000,
      uptimeSeconds: 60,
      persistentShell: true,
    },
    tunnel: {
      status: 'stopped',
      url: '',
      cloudflared: { found: true, path: 'C:\\Users\\me\\AppData\\Roaming\\PickleLink\\cloudflared\\cloudflared.exe' },
      downloading: false,
      mode: 'tailscale-funnel',
      http2: false,
      tokenSaved: false,
      tailscale: { installed: true, loggedIn: false, backendState: 'Starting', checking: true },
    },
    roots: [],
    execMode: 'off',
    logs: [],
    pendingApprovals: [],
    dataDir: 'C:\\Users\\me\\AppData\\Roaming\\PickleLink',
    stats: { total: 0, denied: 0, lastMs: 0, avgMs: 0 },
    screenCapture: { enabled: false, available: true },
    screenControl: { enabled: false, available: true, endpoints: [] },
    onboardingCompleted: true,
    autoStartTunnel: true,
    autoLaunch: false,
    autoLaunchDetail: '등록되지 않음',
    update: { status: 'idle', currentVersion: '0.2.5' },
    ...patch,
  };
}

describe('렌더러 스모크', () => {
  it('대시보드를 그리고, 자동 시작 배지·확인 중 상태가 보인다', async () => {
    const { Dashboard } = await import('../src/renderer/src/Dashboard');
    const html = renderToStaticMarkup(
      React.createElement(Dashboard, { state: baseState(), onToast: () => undefined }),
    );
    expect(html).toContain('PickleLink');
    expect(html).toContain('자동 시작');
    expect(html).toContain('Tailscale 확인 중');
  });

  it('터널 안내(notice)는 오류가 아닌 안내 줄로 보인다', async () => {
    const { Dashboard } = await import('../src/renderer/src/Dashboard');
    const state = baseState({
      tunnel: {
        ...baseState().tunnel,
        notice: '앱 실행 시 자동 시작: Tailscale에 로그인되어 있지 않아 Funnel을 열지 않았습니다.',
      },
    });
    const html = renderToStaticMarkup(React.createElement(Dashboard, { state, onToast: () => undefined }));
    expect(html).toContain('자동 시작: Tailscale에 로그인되어 있지 않아');
    expect(html).toContain('text-sky-100'); // 안내 톤(하늘색)으로 그린다
  });

  it('Tailscale 카드가 "상태 확인 중"으로 표시되고 로그인 버튼을 앞서 내밀지 않는다', async () => {
    const { TailscaleSetup } = await import('../src/renderer/src/tunnel-ui');
    const html = renderToStaticMarkup(
      React.createElement(TailscaleSetup, { state: baseState(), onToast: () => undefined }),
    );
    expect(html).toContain('확인 중');
    expect(html).toContain('상태 확인 중');
    expect(html).not.toContain('Tailscale 로그인</button>');
  });
});
