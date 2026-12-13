import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultConfig, readConfig, writeConfig } from '../src/main/config';
import { NamedTunnel } from '../src/main/named-tunnel';
import { TailscaleTunnel, findTailscale, friendlyTailscaleError, readTailscaleStatus } from '../src/main/tailscale';
import {
  TunnelConfigError,
  checkNamedTunnelPrereq,
  isNamedTunnelConnected,
  maskSecret,
  namedTunnelArgs,
  normalizePublicUrl,
  parseTailscaleStatus,
  redactSecrets,
  resolveTunnelDraft,
  tailscaleFunnelCommandCandidates,
  tailscaleFunnelOffCommandCandidates,
  validateTunnelToken,
} from '../src/main/tunnel-modes';

/**
 * v0.2.3 — 터널 방식 3가지(빠른 임시 / Cloudflare 고정 / Tailscale Funnel)의
 * 설정 검증, 인자 생성, 토큰 비노출, 상태 파싱을 검증합니다.
 */

const TOKEN = 'eyJhIjoiYWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoiLCJ0IjoiMTIzNDU2Nzg5MCIsInMiOiJzZWNyZXQifQ==';

describe('고정 주소 검증', () => {
  it('https:// 를 자동 보정하고 공백·경로를 정리한다', () => {
    expect(normalizePublicUrl(' pc.okgood0211.blog ')).toBe('https://pc.okgood0211.blog');
    expect(normalizePublicUrl('PC.OkGood0211.blog')).toBe('https://pc.okgood0211.blog');
    expect(normalizePublicUrl('https://pc.example.com/foo?x=1')).toBe('https://pc.example.com');
    expect(normalizePublicUrl(' http://pc.example.com:8443 ')).toBe('https://pc.example.com:8443');
  });

  it('도메인이 아니거나 비어 있으면 이유를 알려주며 거부한다', () => {
    expect(() => normalizePublicUrl('')).toThrow(TunnelConfigError);
    expect(() => normalizePublicUrl('localhost')).toThrow(/도메인/);
    expect(() => normalizePublicUrl('https://')).toThrow();
    expect(() => normalizePublicUrl('ftp://pc.example.com')).toThrow();
  });

  it('고정 터널 시작 전 필요한 값이 모두 있는지 확인한다', () => {
    const settings = { mode: 'cloudflare-named' as const, publicUrl: '', http2: false };
    expect(checkNamedTunnelPrereq(settings, false).ok).toBe(false);
    expect(checkNamedTunnelPrereq(settings, true).message).toContain('고정 주소');
    const ready = checkNamedTunnelPrereq({ ...settings, publicUrl: 'pc.example.com' }, true);
    expect(ready).toEqual({ ok: true, publicUrl: 'https://pc.example.com' });
  });
});

describe('터널 토큰', () => {
  it('빈 값·공백·짧은 값·이상한 문자를 거부한다', () => {
    expect(() => validateTunnelToken('')).toThrow(/비어/);
    expect(() => validateTunnelToken('   ')).toThrow(/비어/);
    expect(() => validateTunnelToken('abcd efgh')).toThrow(/공백/);
    expect(() => validateTunnelToken('short')).toThrow(/짧/);
    expect(() => validateTunnelToken('a'.repeat(30) + '<script>')).toThrow(/문자/);
    expect(validateTunnelToken(`  ${TOKEN}  `)).toBe(TOKEN);
  });

  it('마스킹은 앞 4·뒤 4글자만 남기고 가운데를 가린다', () => {
    const masked = maskSecret(TOKEN);
    expect(masked.startsWith('eyJh')).toBe(true);
    expect(masked.endsWith('fQ==')).toBe(true);
    expect(masked).not.toContain(TOKEN.slice(10, 30));
    expect(masked).toContain('•');
    expect(maskSecret('short')).toBe('••••••••');
  });

  it('로그 줄에 섞인 토큰을 마스킹해 원문을 남기지 않는다', () => {
    const line = `ERR failed to run tunnel --token ${TOKEN}`;
    const redacted = redactSecrets(line, [TOKEN]);
    expect(redacted).not.toContain(TOKEN);
    expect(redacted).toContain('•');
    expect(redacted).toContain('failed to run tunnel');
  });
});

describe('cloudflared Named Tunnel 인자', () => {
  it('토큰으로 tunnel run 을 실행한다 (기본은 프로토콜 플래그 없음)', () => {
    const args = namedTunnelArgs(TOKEN);
    expect(args).toContain('tunnel');
    expect(args).toContain('run');
    expect(args.slice(args.indexOf('--token') + 1)).toEqual([TOKEN]);
    expect(args).not.toContain('--url');
    expect(args).not.toContain('--protocol');
    expect(args).toContain('--no-autoupdate');
  });

  it('HTTP/2 강제 옵션이면 run 앞에 --protocol http2 를 붙인다', () => {
    const args = namedTunnelArgs(TOKEN, { protocol: 'http2' });
    expect(args.slice(args.indexOf('--protocol'), args.indexOf('--protocol') + 2)).toEqual(['--protocol', 'http2']);
    expect(args.indexOf('--protocol')).toBeLessThan(args.indexOf('run'));
    expect(args.indexOf('run')).toBeLessThan(args.indexOf('--token'));
  });

  it('연결 완료 로그만 연결로 인정한다', () => {
    expect(isNamedTunnelConnected('2026-12-13T01:00:00Z INF Registered tunnel connection connIndex=0 connection=abc event=0')).toBe(true);
    expect(isNamedTunnelConnected('INF Starting metrics server on 127.0.0.1:20241/metrics')).toBe(false);
    expect(isNamedTunnelConnected('ERR Failed to dial edge')).toBe(false);
  });
});

describe('Tailscale 상태 파싱', () => {
  const sample = JSON.stringify({
    Version: '1.80.0',
    BackendState: 'Running',
    Self: { DNSName: 'pc-demo.tail1234.ts.net.', Online: true },
  });

  it('DNSName 의 끝 점을 지우고 https 주소를 만든다', () => {
    const status = parseTailscaleStatus(sample);
    expect(status.loggedIn).toBe(true);
    expect(status.online).toBe(true);
    expect(status.dnsName).toBe('pc-demo.tail1234.ts.net');
    expect(status.publicUrl).toBe('https://pc-demo.tail1234.ts.net');
    expect(status.version).toBe('1.80.0');
  });

  it('로그인 전(NeedsLogin)과 깨진 JSON 을 구분한다', () => {
    const needsLogin = parseTailscaleStatus(JSON.stringify({ BackendState: 'NeedsLogin', Self: {} }));
    expect(needsLogin.loggedIn).toBe(false);
    expect(needsLogin.publicUrl).toBeUndefined();
    const broken = parseTailscaleStatus('not json');
    expect(broken.loggedIn).toBe(false);
    expect(broken.error).toBeTruthy();
  });

  it('Funnel 명령 후보는 새 형식 → 포트 숫자 순서이고, 내릴 때는 off → reset 순서다', () => {
    const open = tailscaleFunnelCommandCandidates(4587);
    expect(open[0]).toEqual(['funnel', '--bg', 'http://127.0.0.1:4587']);
    expect(open[1]).toEqual(['funnel', '--bg', '4587']);
    expect(tailscaleFunnelOffCommandCandidates()).toEqual([
      ['funnel', '--bg', 'off'],
      ['funnel', 'reset'],
    ]);
  });

  it('영문 오류를 사용자가 할 수 있는 안내로 바꾼다', () => {
    expect(friendlyTailscaleError('Funnel is not enabled on this tailnet')).toContain('HTTPS');
    expect(friendlyTailscaleError('not logged in')).toContain('로그인');
    expect(friendlyTailscaleError('failed to connect to local tailscaled')).toContain('서비스');
  });

  it('PICKLELINK_TAILSCALE·PATH·기본 설치 경로에서 CLI 를 찾는다', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-tsfind-'));
    const file = path.join(base, process.platform === 'win32' ? 'tailscale.exe' : 'tailscale');
    fs.writeFileSync(file, 'fake');
    expect(findTailscale({ env: { PICKLELINK_TAILSCALE: file }, platform: process.platform })).toEqual({
      found: true,
      path: file,
      source: 'env',
    });
    expect(findTailscale({ env: { PATH: base }, platform: process.platform }).found).toBe(true);
    expect(findTailscale({ platform: process.platform, env: { PATH: path.join(base, 'none') } }).found).toBe(false);
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('터널 설정 저장 규칙', () => {
  const current = { mode: 'quick' as const, publicUrl: '', http2: false };

  it('방식만 바꾸는 요청(온보딩 건너뛰기·방식 선택)은 주소·토큰 없이도 통과한다', () => {
    const resolved = resolveTunnelDraft(current, { mode: 'tailscale-funnel' });
    expect(resolved.settings).toEqual({ mode: 'tailscale-funnel', publicUrl: '', http2: false });
    expect(resolved.token).toBeUndefined();
    expect(resolved.clearToken).toBe(false);
  });

  it('주소·토큰이 들어오면 정리·검증해 다음 설정을 만든다', () => {
    const resolved = resolveTunnelDraft(current, {
      mode: 'cloudflare-named',
      publicUrl: ' pc.example.com ',
      token: ` ${TOKEN} `,
      http2: true,
    });
    expect(resolved.settings).toEqual({ mode: 'cloudflare-named', publicUrl: 'https://pc.example.com', http2: true });
    expect(resolved.token).toBe(TOKEN);
  });

  it('잘못된 방식·주소·토큰은 저장하지 않고 오류를 낸다', () => {
    expect(() => resolveTunnelDraft(current, { mode: 'nope' as never })).toThrow(TunnelConfigError);
    expect(() => resolveTunnelDraft(current, { publicUrl: 'not a domain' })).toThrow(TunnelConfigError);
    expect(() => resolveTunnelDraft(current, { token: 'short' })).toThrow(TunnelConfigError);
  });

  it('설정 파일에 터널 방식·주소·HTTP/2·암호문을 저장하고 다시 읽는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-cfg-'));
    const cfg = {
      ...defaultConfig(dir),
      tunnelMode: 'cloudflare-named' as const,
      tunnelPublicUrl: 'https://pc.example.com',
      tunnelHttp2: true,
      tunnelTokenSealed: 'sealed-token-blob',
    };
    writeConfig(dir, cfg);
    const loaded = readConfig(dir, dir);
    expect(loaded.tunnelMode).toBe('cloudflare-named');
    expect(loaded.tunnelPublicUrl).toBe('https://pc.example.com');
    expect(loaded.tunnelHttp2).toBe(true);
    expect(loaded.tunnelTokenSealed).toBe('sealed-token-blob');
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).not.toContain(TOKEN);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('알 수 없는 방식과 빈 암호문은 기본값으로 되돌린다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-cfg2-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ tunnelMode: 'bad-mode', tunnelTokenSealed: '', tunnelPublicUrl: 42 }),
    );
    const loaded = readConfig(dir, dir);
    expect(loaded.tunnelMode).toBe('quick');
    expect(loaded.tunnelTokenSealed).toBeUndefined();
    expect(loaded.tunnelPublicUrl).toBe('');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const posix = process.platform !== 'win32';
let base = '';

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-tunnels-'));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function sh(name: string, body: string): string {
  const file = path.join(base, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('조건을 기다리다 시간이 초과됐습니다.'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

describe.runIf(posix)('NamedTunnel 실행', () => {
  it('연결 완료 로그를 보면 고정 주소로 연결됐다고 알린다', async () => {
    const argsFile = path.join(base, 'args.txt');
    const file = sh(
      'cloudflared',
      [
        `echo "$@" > "${argsFile}"`,
        'echo "2026-12-13T01:00:00Z INF Registered tunnel connection connIndex=0 connection=abc event=0" 1>&2',
        'sleep 5',
      ].join('\n'),
    );

    const connected: string[] = [];
    const tunnel = new NamedTunnel();
    tunnel.start(
      file,
      { token: TOKEN, publicUrl: 'https://pc.example.com' },
      { onConnected: (url) => connected.push(url) },
    );

    await waitFor(() => connected.length > 0);
    const args = fs.readFileSync(argsFile, 'utf8');
    expect(args).toContain('run');
    expect(args).toContain('--token');
    expect(args).toContain(TOKEN);
    expect(args).not.toContain('--protocol');
    expect(connected).toEqual(['https://pc.example.com']);
    expect(tunnel.isConnected).toBe(true);
    expect(tunnel.url).toBe('https://pc.example.com');
    await tunnel.stop();
    expect(tunnel.running).toBe(false);
  });

  it('오류 메시지에 토큰 원문을 남기지 않는다', async () => {
    const file = sh(
      'cloudflared',
      ['for last; do :; done', 'echo "ERR invalid tunnel token $last" 1>&2', 'exit 1'].join('\n'),
    );

    let message: string | undefined;
    const tunnel = new NamedTunnel();
    tunnel.start(
      file,
      { token: TOKEN, publicUrl: 'https://pc.example.com' },
      {
        onExit: (_code, error) => {
          message = error;
        },
      },
    );

    await waitFor(() => message !== undefined);
    expect(message).toContain('code 1');
    expect(message).toContain('invalid tunnel token');
    expect(message).not.toContain(TOKEN);
    expect(message).toContain('•');
  });

  it('연결 완료 로그가 없으면 제한 시간에 알린다', async () => {
    const file = sh('cloudflared', 'echo "INF Starting metrics server" 1>&2\nsleep 5');
    let timedOut = false;
    const tunnel = new NamedTunnel();
    tunnel.start(
      file,
      { token: TOKEN, publicUrl: 'https://pc.example.com', connectTimeoutMs: 150 },
      { onTimeout: () => (timedOut = true) },
    );
    await waitFor(() => timedOut);
    expect(tunnel.isConnected).toBe(false);
    await tunnel.stop();
  });
});

describe.runIf(posix)('TailscaleTunnel 실행', () => {
  it('funnel 을 열고 status 의 DNSName 으로 고정 주소를 읽는다', async () => {
    const logFile = path.join(base, 'commands.txt');
    const file = sh(
      'tailscale',
      [
        `echo "$@" >> "${logFile}"`,
        'if [ "$1" = "status" ]; then',
        '  echo \'{"Version":"1.80.0","BackendState":"Running","Self":{"DNSName":"pc-demo.tail1234.ts.net.","Online":true}}\'',
        '  exit 0',
        'fi',
        'exit 0',
      ].join('\n'),
    );

    const urls: string[] = [];
    const tunnel = new TailscaleTunnel();
    const result = await tunnel.start(file, 4587, { onUrl: (url) => urls.push(url) });

    expect(result).toEqual({ ok: true, url: 'https://pc-demo.tail1234.ts.net' });
    expect(urls).toEqual(['https://pc-demo.tail1234.ts.net']);
    expect(tunnel.running).toBe(true);
    const commands = fs.readFileSync(logFile, 'utf8');
    expect(commands).toContain('funnel --bg http://127.0.0.1:4587');
    expect(commands).toContain('status --json');

    await tunnel.stop();
    expect(tunnel.running).toBe(false);
    const after = fs.readFileSync(logFile, 'utf8');
    expect(after).toContain('funnel --bg off');
  });

  it('Funnel 이 꺼진 tailnet 이면 관리 콘솔 안내를 돌려준다', async () => {
    const file = sh('tailscale', 'echo "Funnel is not enabled on this tailnet" 1>&2\nexit 1');
    const tunnel = new TailscaleTunnel();
    const result = await tunnel.start(file, 4587);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('HTTPS');
    expect(tunnel.running).toBe(false);
  });

  it('로그인 전이면 status 결과에 이유를 담는다', async () => {
    const file = sh('tailscale', 'echo \'{"BackendState":"NeedsLogin","Self":{}}\'\nexit 0');
    const status = await readTailscaleStatus(file);
    expect(status.installed).toBe(true);
    expect(status.loggedIn).toBe(false);
    expect(status.publicUrl).toBeUndefined();
  });
});
