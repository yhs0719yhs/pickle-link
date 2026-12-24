import { describe, expect, it } from 'vitest';
import {
  MAC_LAUNCH_AGENT_LABEL,
  MacLoginItem,
  macLaunchAgentPath,
  macLaunchAgentPlist,
  parseMacLaunchAgentPlist,
  samePath,
  type MacFsApi,
} from '../src/main/autolaunch';
import { MAC_TAILSCALE_APP_BINARY, friendlyTailscaleError, tailscaleCandidates } from '../src/main/tailscale';
import { MAC_MANUAL_UPDATE_NOTE, updateSupport } from '../src/main/update-policy';
import { tailscaleInstallHint, tailscaleManualInstallHint } from '../src/shared/tailscale';

/**
 * v0.2.7 — macOS 미서명 빌드 지원.
 *
 * Electron 없이 돌아가는 부분(Tailscale 탐색 경로·LaunchAgent plist·업데이트 정책·안내 문구)을
 * 검증합니다. 실제 macOS 실기기 동작(Gatekeeper·화면 기록 권한·재부팅 자동 시작)은 CI 빌드로만
 * 확인되며 여기서는 다루지 않습니다.
 */

const MAC_EXEC = '/Applications/PickleLink.app/Contents/MacOS/PickleLink';

function memoryFs(): MacFsApi & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    existsSync: (file) => files.has(file),
    readFileSync: (file) => {
      const value = files.get(file);
      if (value === undefined) throw new Error(`ENOENT: ${file}`);
      return value;
    },
    mkdirSync: () => undefined,
    writeFileSync: (file, data) => {
      files.set(file, data);
    },
    unlinkSync: (file) => {
      files.delete(file);
    },
  };
}

describe('macOS Tailscale CLI 탐색 경로', () => {
  it('앱 번들 안의 CLI 와 Homebrew(Apple Silicon·Intel)·~/bin 경로를 모두 훑는다', () => {
    const files = tailscaleCandidates({
      platform: 'darwin',
      env: { HOME: '/Users/me', PATH: '/usr/bin:/bin' },
    }).map((candidate) => candidate.file);
    expect(files[0]).toBe('/usr/bin/tailscale'); // PATH
    expect(files).toContain(MAC_TAILSCALE_APP_BINARY);
    expect(MAC_TAILSCALE_APP_BINARY).toBe('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    expect(files).toContain('/opt/homebrew/bin/tailscale');
    expect(files).toContain('/usr/local/bin/tailscale');
    expect(files).toContain('/Users/me/bin/tailscale');
  });

  it('macOS 에서는 설치 안내가 macOS 다운로드 페이지를 가리킨다', () => {
    expect(tailscaleInstallHint('darwin')).toContain('https://tailscale.com/download/mac');
    expect(tailscaleManualInstallHint('darwin')).toContain('https://tailscale.com/download/mac');
    expect(tailscaleManualInstallHint('darwin')).toContain('brew install --cask tailscale');
    expect(tailscaleManualInstallHint('linux')).toContain('https://tailscale.com/download/linux');
  });

  it('macOS 서비스 오류 안내는 Tailscale 앱·공식 다운로드 페이지를 안내한다', () => {
    const message = friendlyTailscaleError('failed to connect to local tailscaled', 'darwin');
    expect(message).toContain('Tailscale 앱');
    expect(message).toContain('https://tailscale.com/download/mac');
    const sandboxed = friendlyTailscaleError('Tailscale CLI is not available for the App Store version', 'darwin');
    expect(sandboxed).toContain('https://tailscale.com/download/mac');
  });
});

describe('macOS LaunchAgent 로그인 항목', () => {
  it('plist 는 ProgramArguments 에 실행 파일과 --hidden 을 넣고 RunAtLoad 로 켠다', () => {
    const plist = macLaunchAgentPlist({ path: MAC_EXEC, args: ['--hidden'] });
    expect(plist).toContain(`<string>${MAC_LAUNCH_AGENT_LABEL}</string>`);
    expect(plist).toContain('<key>RunAtLoad</key>');
    expect(plist).toContain('<true/>');
    expect(parseMacLaunchAgentPlist(plist)).toEqual({ path: MAC_EXEC, args: ['--hidden'] });
  });

  it('경로에 XML 특수 문자가 있어도 왕복 변환된다', () => {
    const odd = '/Users/me/Apps & Tools/Pickle<Link>.app/Contents/MacOS/PickleLink';
    const plist = macLaunchAgentPlist({ path: odd, args: ['--hidden'] });
    expect(plist).not.toContain('Apps & Tools');
    expect(parseMacLaunchAgentPlist(plist)).toEqual({ path: odd, args: ['--hidden'] });
  });

  it('망가진 plist 는 등록되지 않은 것으로 본다', () => {
    expect(parseMacLaunchAgentPlist('')).toBeNull();
    expect(parseMacLaunchAgentPlist('<plist><dict></dict></plist>')).toBeNull();
    expect(parseMacLaunchAgentPlist('<key>ProgramArguments</key><array></array>')).toBeNull();
  });

  it('켜면 ~/Library/LaunchAgents 에 plist 를 쓰고, 다시 읽어 켜짐을 확인한다', async () => {
    const api = memoryFs();
    const item = new MacLoginItem({ path: MAC_EXEC, args: ['--hidden'] }, { home: '/Users/me', api });
    expect(item.file).toBe(macLaunchAgentPath('/Users/me'));
    expect(item.file).toBe(`/Users/me/Library/LaunchAgents/${MAC_LAUNCH_AGENT_LABEL}.plist`);

    const before = await item.status();
    expect(before.enabled).toBe(false);

    const enabled = await item.enable();
    expect(enabled.enabled).toBe(true);
    expect(enabled.stale).toBe(false);
    expect(enabled.detail).toContain('창 숨김');
    expect(api.files.has(item.file)).toBe(true);
    expect(item.read()).toEqual({ path: MAC_EXEC, args: ['--hidden'] });

    const disabled = await item.disable();
    expect(disabled.enabled).toBe(false);
    expect(api.files.has(item.file)).toBe(false);
  });

  it('다른 경로가 등록되어 있으면 켜짐이 아니라 stale 로 알린다', async () => {
    const api = memoryFs();
    const item = new MacLoginItem({ path: MAC_EXEC, args: ['--hidden'] }, { home: '/Users/me', api });
    api.files.set(
      item.file,
      macLaunchAgentPlist({ path: '/Applications/PickleLink-old.app/Contents/MacOS/PickleLink', args: ['--hidden'] }),
    );
    const status = await item.status();
    expect(status.enabled).toBe(false);
    expect(status.stale).toBe(true);
  });

  it('macOS 경로 비교는 대소문자를 구분하지 않는다', () => {
    expect(samePath('/Applications/PickleLink.app/Contents/MacOS/PickleLink', MAC_EXEC.toLowerCase(), 'darwin')).toBe(true);
    expect(samePath('/Applications/PickleLink.app', '/Applications/Other.app', 'darwin')).toBe(false);
  });
});

describe('macOS 자동 업데이트 정책', () => {
  it('패키징된 macOS 빌드는 자동 업데이트 대신 수동 다운로드 안내를 쓴다', () => {
    const support = updateSupport({ platform: 'darwin', isPackaged: true });
    expect(support.supported).toBe(false);
    expect(support.note).toBe(MAC_MANUAL_UPDATE_NOTE);
    expect(support.note).toContain('.dmg');
    expect(support.note).toContain('Releases');
  });

  it('Windows 설치판은 그대로 자동 업데이트를 쓴다', () => {
    expect(updateSupport({ platform: 'win32', isPackaged: true }).supported).toBe(true);
    expect(updateSupport({ platform: 'linux', isPackaged: true }).supported).toBe(true);
  });

  it('개발 빌드·Windows 포터블은 예전처럼 지원하지 않음으로 안내한다', () => {
    expect(updateSupport({ platform: 'win32', isPackaged: false }).supported).toBe(false);
    const portable = updateSupport({ platform: 'win32', isPackaged: true, portable: true });
    expect(portable.supported).toBe(false);
    expect(portable.note).toContain('포터블');
  });
});
