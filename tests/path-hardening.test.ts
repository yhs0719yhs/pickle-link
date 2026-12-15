import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PathGuardError, isInside, resolveSafePath } from '../src/main/security/paths';
import { isSensitivePath } from '../src/main/security/sensitive';
import { comparisonKey, isWindowsNamespacePath, stripWindowsNamespace } from '../src/main/security/win-path';

/**
 * v0.2.6 — 디스콰이엇 보안 댓글 ①·② 대응.
 *
 * Windows 는 대소문자·8.3 단축명(ADMINI~1)·`\\?\C:` 별칭이 있어서 문자열 prefix 비교만
 * 하면 우회될 수 있습니다. 우리는 비교 전에 표기를 정규화하고, 실제로 존재하는 부분은
 * realpath 로 긴 이름을 얻은 뒤 비교합니다. 아래 테스트가 그 규칙을 고정합니다.
 */

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-alias-'));
  root = path.join(base, 'shared');
  outside = path.join(base, 'private');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('Windows 경로 별칭 정규화', () => {
  it('네임스페이스 접두사를 알아본다', () => {
    expect(isWindowsNamespacePath('\\\\?\\C:\\Users\\a')).toBe(true);
    expect(isWindowsNamespacePath('\\\\.\\C:\\Users\\a')).toBe(true);
    expect(isWindowsNamespacePath('\\\\?\\UNC\\srv\\share')).toBe(true);
    expect(isWindowsNamespacePath('C:\\Users\\a')).toBe(false);
    expect(isWindowsNamespacePath('/home/a')).toBe(false);
  });

  it('`\\\\?\\C:` 와 `C:` 를 같은 폴더로 본다', () => {
    expect(stripWindowsNamespace('\\\\?\\C:\\Users\\User')).toBe('C:\\Users\\User');
    expect(stripWindowsNamespace('\\\\?\\UNC\\srv\\share\\x')).toBe('\\\\srv\\share\\x');
    expect(comparisonKey('\\\\?\\C:\\Users\\User', 'win32')).toBe(comparisonKey('C:\\Users\\User', 'win32'));
    expect(isInside('\\\\?\\C:\\Users\\User', 'C:\\Users\\User\\Docs', 'win32')).toBe(true);
    expect(isInside('C:\\Users\\User', '\\\\?\\C:\\Users\\User\\Docs', 'win32')).toBe(true);
  });

  it('대소문자·구분자·끝 점/공백 표기 차이를 흡수한다', () => {
    expect(isInside('C:\\Program Files\\App', 'c:/program files/app/x.txt', 'win32')).toBe(true);
    expect(isInside('C:\\data', 'C:\\data\\sub. ', 'win32')).toBe(true);
    expect(isInside('C:\\data', 'C:\\data.\\sub', 'win32')).toBe(true);
    // 경계는 그대로 지킨다 (data 와 data2 는 다른 폴더)
    expect(isInside('C:\\data', 'C:\\data2\\x', 'win32')).toBe(false);
    expect(isInside('C:\\data', 'C:\\datax', 'win32')).toBe(false);
  });

  it('8.3 단축명은 문자열로 풀지 않고 realpath 결과로만 판단한다', () => {
    // 실제 파일시스템에서 긴 이름은 realpath 가 긴 이름으로 돌려줍니다(Windows).
    // 여기서는 별칭이 "허용 폴더 안"으로 보이지 않도록, 짧은 이름을 그대로 쓴 경로가
    // 다른 폴더와 섞이지 않는지(경계 문자) 확인합니다.
    expect(isInside('C:\\Users\\User', 'C:\\Users\\User\\ADMINI~1\\x.txt', 'win32')).toBe(true);
    expect(isInside('C:\\Users\\User\\Docs', 'C:\\Users\\User\\ADMINI~1\\x.txt', 'win32')).toBe(false);
    expect(isInside('C:\\Users\\User', 'C:\\Users\\User2\\ADMINI~1\\x.txt', 'win32')).toBe(false);
  });
});

describe('Windows 네임스페이스 경로 요청', () => {
  it('`\\\\?\\C:` 입력은 400 으로 거부한다 (OS 정규화를 건너뛰는 경로)', () => {
    for (const raw of ['\\\\?\\C:\\Windows\\System32\\config\\SAM', '\\\\.\\C:\\private\\secret.txt']) {
      try {
        resolveSafePath(raw, ['C:\\shared'], { platform: 'win32' });
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(PathGuardError);
        expect((error as PathGuardError).code).toBe('invalid_path');
        expect((error as PathGuardError).message).toContain('네임스페이스');
      }
    }
  });

  it('realpath 가 `\\\\?\\` 접두사를 붙여 돌려줘도 같은 폴더로 인정한다 (긴 경로 오탐 방지)', () => {
    const api = {
      platform: 'win32' as const,
      exists: () => true,
      realpath: (p: string) => `\\\\?\\${p}`,
      isDirectory: () => true,
    };
    const result = resolveSafePath('C:\\shared\\hello.txt', ['C:\\shared'], { platform: 'win32', api });
    expect(result).toContain('hello.txt');
  });

  it('민감 경로 검사도 `\\\\?\\` 접두사에 속지 않는다', () => {
    expect(isSensitivePath('\\\\?\\C:\\Windows\\System32\\config\\SAM', 'win32')).toBe(true);
    expect(isSensitivePath('\\\\.\\C:\\Windows\\System32\\drivers\\etc\\hosts', 'win32')).toBe(true);
    expect(isSensitivePath('\\\\?\\C:\\Users\\User\\Documents\\note.txt', 'win32')).toBe(false);
    // macOS/Linux 쪽 표기 흔들림도 그대로 잡는다
    expect(isSensitivePath('//etc/shadow', 'linux')).toBe(true);
    expect(isSensitivePath('/etc/shadow', 'linux')).toBe(true);
  });
});
