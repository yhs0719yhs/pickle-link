import { describe, expect, it } from 'vitest';
import {
  formatRunValue,
  parseRegistryQuery,
  parseRunValue,
  resolveLaunchTarget,
  samePath,
  WindowsLoginItem,
  RUN_KEY,
  RUN_VALUE,
} from '../src/main/autolaunch';

const EXE = 'C:\\Users\\me\\AppData\\Local\\Programs\\PickleLink\\PickleLink.exe';

const QUERY_OUTPUT = [
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  `    ${RUN_VALUE}    REG_SZ    "${EXE}" --hidden`,
  '    OneDrive    REG_SZ    "C:\\Users\\me\\OneDrive.exe" /background',
  '',
].join('\r\n');

describe('자동 시작 등록 값', () => {
  it('일반 설치판은 실행 파일 경로를 쓴다', () => {
    const target = resolveLaunchTarget({ platform: 'win32', execPath: EXE, env: {} });
    expect(target).toEqual({ path: EXE, args: ['--hidden'] });
    expect(formatRunValue(target)).toBe(`"${EXE}" --hidden`);
  });

  it('포터블 빌드는 매번 바뀌는 임시 경로 대신 배포된 .exe 를 가리킨다', () => {
    const target = resolveLaunchTarget({
      platform: 'win32',
      execPath: 'C:\\Users\\me\\AppData\\Local\\Temp\\2F3A1\\PickleLink.exe',
      env: { PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\PickleLink-Portable-0.2.2.exe' },
    });
    expect(target.path).toBe('D:\\Tools\\PickleLink-Portable-0.2.2.exe');
    expect(target.args).toEqual(['--hidden']);
  });

  it('Windows 가 아니면 PORTABLE_EXECUTABLE_FILE 를 무시한다', () => {
    const target = resolveLaunchTarget({ platform: 'linux', execPath: '/opt/picklelink', env: { PORTABLE_EXECUTABLE_FILE: '/tmp/x' } });
    expect(target.path).toBe('/opt/picklelink');
  });

  it('Run 값 문자열을 읽고 다시 만든다', () => {
    const parsed = parseRunValue(`"${EXE}" --hidden`);
    expect(parsed).toEqual({ path: EXE, args: ['--hidden'] });
    expect(parseRunValue('C:\\PickleLink.exe --hidden')).toEqual({ path: 'C:\\PickleLink.exe', args: ['--hidden'] });
    expect(parseRunValue('C:\\PickleLink.exe')).toEqual({ path: 'C:\\PickleLink.exe', args: [] });
    expect(parseRunValue('')).toBeNull();
    expect(parseRunValue(null)).toBeNull();
  });

  it('reg query 출력에서 우리 값만 찾는다', () => {
    expect(parseRegistryQuery(QUERY_OUTPUT)).toBe(`"${EXE}" --hidden`);
    expect(parseRegistryQuery(QUERY_OUTPUT, 'OneDrive')).toBe('"C:\\Users\\me\\OneDrive.exe" /background');
    expect(parseRegistryQuery('', RUN_VALUE)).toBeNull();
    expect(parseRegistryQuery('HKEY_CURRENT_USER\\...\r\n', RUN_VALUE)).toBeNull();
  });

  it('경로 비교는 대소문자·슬래시를 구분하지 않는다', () => {
    expect(samePath(EXE, EXE.toLowerCase(), 'win32')).toBe(true);
    expect(samePath(EXE, EXE.replace(/\\/g, '/'), 'win32')).toBe(true);
    expect(samePath(EXE, 'C:\\Other\\PickleLink.exe', 'win32')).toBe(false);
  });
});

describe('WindowsLoginItem', () => {
  it('등록되지 않은 상태를 꺼짐으로 본다', async () => {
    const calls: string[][] = [];
    const item = new WindowsLoginItem({ path: EXE, args: ['--hidden'] }, async (args) => {
      calls.push(args);
      return { code: 1, stdout: '', stderr: 'ERROR: The system was unable to find the specified registry key or value.' };
    });
    const status = await item.status();
    expect(status.enabled).toBe(false);
    expect(calls[0]).toEqual(['query', RUN_KEY, '/v', RUN_VALUE]);
  });

  it('켜면 HKCU\\...\\Run 에 --hidden 과 함께 쓴 뒤 다시 읽어 확인한다', async () => {
    const calls: string[][] = [];
    const item = new WindowsLoginItem({ path: EXE, args: ['--hidden'] }, async (args) => {
      calls.push(args);
      if (args[0] === 'add') return { code: 0, stdout: 'The operation completed successfully.', stderr: '' };
      return { code: 0, stdout: QUERY_OUTPUT, stderr: '' };
    });
    const status = await item.enable();
    expect(status.enabled).toBe(true);
    expect(status.stale).toBe(false);
    expect(calls[0]).toEqual([
      'add',
      RUN_KEY,
      '/v',
      RUN_VALUE,
      '/t',
      'REG_SZ',
      '/d',
      `"${EXE}" --hidden`,
      '/f',
    ]);
    expect(status.detail).toContain('창 숨김');
  });

  it('다른 버전 경로가 등록되어 있으면 stale 로 알린다', async () => {
    const old = 'C:\\Users\\me\\AppData\\Local\\Programs\\PickleLink\\app-0.2.0\\PickleLink.exe';
    const item = new WindowsLoginItem({ path: EXE, args: ['--hidden'] }, async (args) =>
      args[0] === 'query'
        ? { code: 0, stdout: `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    ${RUN_VALUE}    REG_SZ    "${old}" --hidden`, stderr: '' }
        : { code: 0, stdout: '', stderr: '' },
    );
    const status = await item.status();
    expect(status.enabled).toBe(false);
    expect(status.stale).toBe(true);
  });

  it('등록 해제 뒤에도 값이 남아 있으면 켜짐으로 보고한다', async () => {
    let deleted = false;
    const item = new WindowsLoginItem({ path: EXE, args: ['--hidden'] }, async (args) => {
      if (args[0] === 'delete') {
        deleted = true;
        return { code: 1, stdout: '', stderr: 'access denied' };
      }
      return deleted
        ? { code: 0, stdout: QUERY_OUTPUT, stderr: '' }
        : { code: 0, stdout: QUERY_OUTPUT, stderr: '' };
    });
    const status = await item.disable();
    expect(status.enabled).toBe(true);
    expect(status.error).toContain('access denied');
  });
});
