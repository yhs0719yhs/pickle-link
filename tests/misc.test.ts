import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cloudflaredDownloadUrl, findCloudflared, parseTunnelUrl } from '../src/main/cloudflared';
import { readConfig, writeConfig, defaultConfig } from '../src/main/config';
import { isSensitivePath, isSensitiveRoot } from '../src/main/security/sensitive';

let base: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-misc-'));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('cloudflared', () => {
  it('플랫폼별 공식 다운로드 URL 을 만든다', () => {
    expect(cloudflaredDownloadUrl('win32', 'x64')).toContain('cloudflared-windows-amd64.exe');
    expect(cloudflaredDownloadUrl('linux', 'x64')).toContain('cloudflared-linux-amd64');
    expect(cloudflaredDownloadUrl('darwin', 'arm64')).toContain('cloudflared-darwin-arm64.tgz');
    expect(cloudflaredDownloadUrl('linux', 'arm64')).toContain('cloudflared-linux-arm64');
  });

  it('trycloudflare URL 을 로그에서 파싱한다', () => {
    const line = '2026-12-12T20:00:00Z INF |  https://tidy-lamp-mint-brave.trycloudflare.com  |';
    expect(parseTunnelUrl(line)).toBe('https://tidy-lamp-mint-brave.trycloudflare.com');
    expect(parseTunnelUrl('no url here')).toBeNull();
    expect(parseTunnelUrl('https://example.com')).toBeNull();
  });

  it('앱 데이터 폴더의 바이너리를 찾는다', () => {
    const dir = path.join(base, 'cloudflared');
    fs.mkdirSync(dir, { recursive: true });
    const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const file = path.join(dir, name);
    fs.writeFileSync(file, 'fake');
    const found = findCloudflared({ extraDirs: [dir], env: { PATH: '' }, platform: process.platform });
    expect(found.found).toBe(true);
    expect(found.path).toBe(file);
  });

  it('없으면 found=false', () => {
    const found = findCloudflared({ extraDirs: [path.join(base, 'none')], env: { PATH: '' }, platform: process.platform });
    expect(found.found).toBe(false);
  });
});

describe('config', () => {
  it('설정을 저장하고 다시 읽는다', () => {
    const dir = path.join(base, 'cfg');
    const cfg = { ...defaultConfig(base), roots: [path.join(base, 'Documents')], execMode: 'approve' as const, deviceName: 'MY-PC', port: 4590 };
    writeConfig(dir, cfg);
    const loaded = readConfig(dir, base);
    expect(loaded.deviceName).toBe('MY-PC');
    expect(loaded.port).toBe(4590);
    expect(loaded.execMode).toBe('approve');
    expect(loaded.roots).toEqual([path.join(base, 'Documents')]);
    const mode = fs.statSync(path.join(dir, 'config.json')).mode & 0o777;
    expect(mode & 0o077).toBe(0);
  });

  it('깨진 설정 파일은 기본값으로 복구한다', () => {
    const dir = path.join(base, 'cfg2');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), '{broken');
    const loaded = readConfig(dir, base);
    expect(loaded.version).toBe(1);
    expect(loaded.execMode).toBe('off');
  });

  it('앱 실행 시 터널 자동 시작은 기본으로 꺼져 있고 저장·복원된다', () => {
    const dir = path.join(base, 'cfg3');
    expect(defaultConfig(base).autoStartTunnel).toBe(false);
    expect(readConfig(path.join(base, 'none'), base).autoStartTunnel).toBe(false);

    writeConfig(dir, { ...defaultConfig(base), autoStartTunnel: true, tunnelMode: 'tailscale-funnel' });
    const loaded = readConfig(dir, base);
    expect(loaded.autoStartTunnel).toBe(true);
    expect(loaded.tunnelMode).toBe('tailscale-funnel');
  });

  it('v0.2.4 이하의 tunnelAutoStart 값을 새 이름으로 옮긴다', () => {
    const dir = path.join(base, 'cfg4');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ version: 1, tunnelAutoStart: true, tunnelMode: 'quick' }));
    const loaded = readConfig(dir, base);
    expect(loaded.autoStartTunnel).toBe(true);
    expect(loaded.tunnelAutoStart).toBeUndefined();
  });
});

describe('민감 경로', () => {
  it('자격증명 폴더와 파일을 감지한다', () => {
    expect(isSensitivePath('/home/u/.ssh/id_rsa', 'linux')).toBe(true);
    expect(isSensitivePath('/home/u/.aws/credentials', 'linux')).toBe(true);
    expect(isSensitivePath('/home/u/project/.npmrc', 'linux')).toBe(true);
    expect(isSensitivePath('/home/u/.kube/config', 'linux')).toBe(true);
    expect(isSensitivePath('/home/u/project/app.ts', 'linux')).toBe(false);
  });

  it('브라우저 쿠키/비밀번호를 감지한다', () => {
    expect(isSensitivePath('/home/u/.config/google-chrome/Default/Login Data', 'linux')).toBe(true);
    expect(isSensitivePath('/home/u/.config/google-chrome/Default/Cookies', 'linux')).toBe(true);
    expect(isSensitivePath('/Users/u/Library/Application Support/Google/Chrome/User Data/Default/Login Data', 'darwin')).toBe(true);
  });

  it('OS 내부 경로를 감지한다', () => {
    expect(isSensitivePath('C:\\Windows\\System32\\config\\SAM', 'win32')).toBe(true);
    expect(isSensitivePath('C:\\Users\\u\\notes.txt', 'win32')).toBe(false);
    expect(isSensitivePath('/etc/shadow', 'linux')).toBe(true);
    expect(isSensitivePath('/System/Library/x', 'darwin')).toBe(true);
  });

  it('너무 넓은 루트(드라이브/파일시스템 루트)를 거부한다', () => {
    expect(isSensitiveRoot('C:\\', 'win32')).toBe(true);
    expect(isSensitiveRoot('/', 'linux')).toBe(true);
    expect(isSensitiveRoot('/home/u/Documents', 'linux')).toBe(false);
  });
});
