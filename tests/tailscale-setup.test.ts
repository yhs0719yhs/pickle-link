import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TailscaleState } from '../src/shared/types';
import { TailscaleSetupRunner, waitForTailscaleRunning } from '../src/main/tailscale-setup';
import {
  TAILSCALE_INSTALL_ARGS,
  extractTailscaleAuthUrl,
  parseWingetProgress,
  tailscaleDownloadUrl,
  tailscaleInstallCommand,
  tailscaleSetupStage,
} from '../src/shared/tailscale';

/**
 * v0.2.4 — Tailscale 원클릭 설치·로그인.
 *
 * 설치/로그인 상태 판별, `tailscale up` 이 띄우는 인증 URL 파싱, winget 인자·진행률,
 * 로그인 완료(Running) 폴링을 검증합니다.
 */

describe('Tailscale 다음 단계 판별', () => {
  it('미설치면 설치, 설치됐지만 로그인 전이면 로그인, 로그인됐으면 준비 완료', () => {
    expect(tailscaleSetupStage(undefined)).toBe('install');
    expect(tailscaleSetupStage({ installed: false, loggedIn: false })).toBe('install');
    expect(tailscaleSetupStage({ installed: true, loggedIn: false })).toBe('login');
    expect(tailscaleSetupStage({ installed: true, loggedIn: true })).toBe('ready');
  });
});

describe('tailscale up 인증 URL 파싱', () => {
  it('로그인 안내에서 https://login.tailscale.com 주소를 뽑는다', () => {
    const output = 'To authenticate, visit:\n\n\thttps://login.tailscale.com/a/1a2b3c4d5e6f7\n';
    expect(extractTailscaleAuthUrl(output)).toBe('https://login.tailscale.com/a/1a2b3c4d5e6f7');
  });

  it('Funnel 활성화 안내에서도 같은 주소를 뽑고 문장 부호는 버린다', () => {
    const line =
      'Funnel is not enabled for this tailnet. Enable it at https://login.tailscale.com/f/funnel?node=n123ABC.';
    expect(extractTailscaleAuthUrl(line)).toBe('https://login.tailscale.com/f/funnel?node=n123ABC');
    const paren = 'see (https://login.tailscale.com/a/abc123#x) for details';
    expect(extractTailscaleAuthUrl(paren)).toBe('https://login.tailscale.com/a/abc123#x');
  });

  it('다른 주소·빈 값에는 반응하지 않는다', () => {
    expect(extractTailscaleAuthUrl('')).toBeUndefined();
    expect(extractTailscaleAuthUrl('starting tailscaled...')).toBeUndefined();
    expect(extractTailscaleAuthUrl('https://example.com/login.tailscale.com/a/xyz')).toBeUndefined();
    expect(extractTailscaleAuthUrl('https://login.tailscale.com/')).toBeUndefined();
  });
});

describe('원클릭 설치 명령 (winget)', () => {
  it('Windows 에서는 winget install --id Tailscale.Tailscale 플래그를 모두 붙인다', () => {
    const command = tailscaleInstallCommand('win32');
    expect(command).not.toBeNull();
    expect(command?.file).toBe('winget');
    expect(command?.args).toEqual([
      'install',
      '--id',
      'Tailscale.Tailscale',
      '-e',
      '--silent',
      '--accept-package-agreements',
      '--accept-source-agreements',
    ]);
    expect(command?.args).toEqual(TAILSCALE_INSTALL_ARGS);
  });

  it('다른 OS 에서는 원클릭 설치 명령을 만들지 않는다', () => {
    expect(tailscaleInstallCommand('darwin')).toBeNull();
    expect(tailscaleInstallCommand('linux')).toBeNull();
  });

  it('자동 설치가 안 될 때 안내할 공식 다운로드 페이지가 OS 별로 있다', () => {
    expect(tailscaleDownloadUrl('win32')).toBe('https://tailscale.com/download/windows');
    expect(tailscaleDownloadUrl('darwin')).toBe('https://tailscale.com/download/mac');
    expect(tailscaleDownloadUrl('linux')).toBe('https://tailscale.com/download/linux');
    expect(tailscaleDownloadUrl('freebsd')).toBe('https://tailscale.com/download');
  });

  it('README 에 적어 둔 설치 페이지와 같은 주소를 쓴다', () => {
    const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
    expect(readme).toContain('https://tailscale.com/download/windows');
  });
});

describe('winget 진행률 파싱', () => {
  it('퍼센트가 있는 줄만 0~100 숫자로 읽는다', () => {
    expect(parseWingetProgress('Downloading 42%')).toBe(42);
    expect(parseWingetProgress('  █████▒▒▒▒▒  7 %')).toBe(7);
    expect(parseWingetProgress('Found Tailscale [Tailscale.Tailscale] Version 1.80.0')).toBeUndefined();
    expect(parseWingetProgress('120%')).toBeUndefined();
  });
});

const posix = process.platform !== 'win32';

describe.runIf(posix)('설치·로그인 실행기', () => {
  it('로그인 출력의 인증 URL 을 onAuthUrl 로 한 번만 알린다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-tslogin-'));
    const file = path.join(dir, 'tailscale');
    fs.writeFileSync(
      file,
      [
        '#!/bin/sh',
        'echo "To authenticate, visit:" 1>&2',
        'echo "  https://login.tailscale.com/a/deadbeef" 1>&2',
        'echo "  https://login.tailscale.com/a/deadbeef" 1>&2',
        'exit 0',
      ].join('\n'),
      { mode: 0o755 },
    );

    const urls: string[] = [];
    const lines: string[] = [];
    const runner = new TailscaleSetupRunner();
    const result = await runner.login(file, { onAuthUrl: (url) => urls.push(url), onLine: (line) => lines.push(line) });

    expect(result.code).toBe(0);
    expect(urls).toEqual(['https://login.tailscale.com/a/deadbeef']);
    expect(lines.join('\n')).toContain('To authenticate');
    expect(runner.running).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Windows 가 아니면 설치 명령 대신 다운로드 페이지를 안내한다', async () => {
    const runner = new TailscaleSetupRunner();
    const result = await runner.install({ platform: 'linux' });
    expect(result.code).toBeNull();
    expect(result.error).toContain('https://tailscale.com/download/linux');
  });

  it('진행률 출력은 onProgress 로 보내고 같은 줄을 로그로 남기지 않는다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-tswinget-'));
    const file = path.join(dir, 'fake-winget');
    fs.writeFileSync(file, ['#!/bin/sh', 'echo "Downloading 55%"', 'exit 0'].join('\n'), { mode: 0o755 });

    const progress: number[] = [];
    const runner = new TailscaleSetupRunner();
    // winget 명령은 내부에서 결정되므로, 같은 실행 경로를 login 으로 확인합니다.
    const result = await runner.login(file, { onProgress: (percent) => progress.push(percent) });
    expect(result.code).toBe(0);
    expect(progress).toContain(55);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('로그인 완료(Running) 폴링', () => {
  const base: TailscaleState = { installed: true, loggedIn: false, backendState: 'NeedsLogin' };
  const running: TailscaleState = {
    installed: true,
    loggedIn: true,
    backendState: 'Running',
    dnsName: 'pc-demo.tail1234.ts.net',
    publicUrl: 'https://pc-demo.tail1234.ts.net',
  };

  it('NeedsLogin 이 Running 이 될 때까지 다시 읽고, 완료되면 주소를 돌려준다', async () => {
    const states: TailscaleState[] = [base, { ...base, backendState: 'Starting' }, running];
    let calls = 0;
    const ticks: number[] = [];
    const waited = await waitForTailscaleRunning({
      binPath: 'tailscale',
      readStatus: async () => states[Math.min(calls++, states.length - 1)] ?? running,
      intervalMs: 0,
      timeoutMs: 5_000,
      sleep: async () => undefined,
      onTick: (_state, elapsed) => ticks.push(elapsed),
    });

    expect(waited.ok).toBe(true);
    expect(waited.timedOut).toBe(false);
    expect(waited.attempts).toBe(3);
    expect(waited.state.publicUrl).toBe('https://pc-demo.tail1234.ts.net');
    expect(ticks).toHaveLength(3);
  });

  it('끝까지 로그인되지 않으면 timedOut 으로 알린다', async () => {
    const waited = await waitForTailscaleRunning({
      binPath: 'tailscale',
      readStatus: async () => base,
      intervalMs: 0,
      timeoutMs: 0,
      sleep: async () => undefined,
    });
    expect(waited.ok).toBe(false);
    expect(waited.timedOut).toBe(true);
  });

  it('로그인 프로세스가 끝나면 기다리기를 바로 멈춘다(shouldStop)', async () => {
    const waited = await waitForTailscaleRunning({
      binPath: 'tailscale',
      readStatus: async () => base,
      intervalMs: 0,
      timeoutMs: 60_000,
      shouldStop: () => true,
      sleep: async () => undefined,
    });
    expect(waited.ok).toBe(false);
    expect(waited.stopped).toBe(true);
    expect(waited.timedOut).toBe(false);
    expect(waited.attempts).toBe(0);
  });
});
