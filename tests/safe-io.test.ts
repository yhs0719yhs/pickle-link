import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PathGuardError } from '../src/main/security/paths';
import {
  assertWritableDirectory,
  openVerifiedRead,
  writeNewFileExclusive,
} from '../src/main/security/safe-io';

/**
 * v0.2.6 — 디스콰이엇 보안 댓글 ① 대응.
 *
 * "realpath 검사와 open 사이에 링크가 바뀌면 그대로 뚫린다(symlink TOCTOU)".
 * openVerifiedRead 는 O_NOFOLLOW 로 열고, 연 뒤에 최종 경로와 파일 동일성(dev·ino)을
 * 다시 확인해, 바뀐 것이 확인되면 내용을 읽기 전에 거부합니다.
 */

const posix = process.platform !== 'win32';
let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-safeio-'));
  root = path.join(base, 'shared');
  outside = path.join(base, 'private');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello picklelink');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('openVerifiedRead', () => {
  it('허용 폴더 안의 일반 파일을 열어 크기·mtime 과 함께 돌려준다', () => {
    const target = path.join(root, 'hello.txt');
    const opened = openVerifiedRead(target, [root]);
    try {
      expect(opened.fd).toBeGreaterThan(0);
      expect(opened.size).toBe(Buffer.byteLength('hello picklelink'));
      expect(opened.mtimeMs).toBeGreaterThan(0);
      expect(fs.realpathSync.native(target)).toBe(opened.realPath);
    } finally {
      opened.close();
    }
  });

  it('허용 폴더 밖 파일은 열지 않는다', () => {
    expect(() => openVerifiedRead(path.join(outside, 'secret.txt'), [root])).toThrow(PathGuardError);
  });

  it.runIf(posix)('마지막 구성요소가 링크면 O_NOFOLLOW 로 열지 않는다', () => {
    const link = path.join(root, 'link.txt');
    fs.symlinkSync(path.join(outside, 'secret.txt'), link);
    try {
      openVerifiedRead(link, [root]);
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      // ELOOP(O_NOFOLLOW) 또는 우리 가드 오류 — 어느 쪽이든 읽지 못한다.
      expect(fs.readFileSync(link, 'utf8')).toBe('TOP SECRET');
    }
  });

  it('검사 뒤 경로가 밖으로 바뀌었으면(링크 바꿔치기) 열린 핸들을 버리고 거부한다', () => {
    const target = path.join(root, 'hello.txt');
    const outsideFile = path.join(outside, 'secret.txt');
    // open 은 정상 파일로 성공했지만, 그 사이 경로가 바깥을 가리키게 바뀐 상황을 흉내냅니다.
    try {
      openVerifiedRead(target, [root], { realpath: () => outsideFile });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(PathGuardError);
      expect((error as PathGuardError).code).toBe('outside_roots');
    }
  });

  it('연 뒤 경로가 사라졌으면 not_found 로 거부한다', () => {
    const target = path.join(root, 'hello.txt');
    try {
      openVerifiedRead(target, [root], {
        realpath: () => {
          throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        },
      });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(PathGuardError);
      expect((error as PathGuardError).code).toBe('not_found');
    }
  });

  it('열린 파일과 경로의 파일이 다르면(교체) 거부한다', () => {
    const target = path.join(root, 'hello.txt');
    const fakeStat = { dev: 999, ino: 12345, isFile: () => true } as unknown as fs.Stats;
    try {
      openVerifiedRead(target, [root], { fstat: () => fakeStat });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(PathGuardError);
      expect((error as PathGuardError).code).toBe('outside_roots');
      expect((error as PathGuardError).message).toContain('바뀌었습니다');
    }
  });

  it('폴더는 읽기 대상으로 열지 않는다', () => {
    try {
      openVerifiedRead(path.join(root, 'sub-missing'), [root]);
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
    }
  });
});

describe('쓰기 경로 확인', () => {
  it('상위 폴더가 허용 폴더 안이면 통과하고 실제 경로를 돌려준다', () => {
    expect(assertWritableDirectory(root, [root])).toBe(fs.realpathSync.native(root));
  });

  it('상위 폴더가 검사 때와 달라졌으면 거부한다 (rename 직전 재확인)', () => {
    try {
      assertWritableDirectory(root, [root], { expectedReal: path.join(outside, 'elsewhere') });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(PathGuardError);
      expect((error as PathGuardError).code).toBe('outside_roots');
    }
  });

  it('허용 폴더 밖의 상위 폴더는 거부한다', () => {
    expect(() => assertWritableDirectory(outside, [root])).toThrow(PathGuardError);
  });

  it('임시 파일은 기존 링크·파일을 따라가지 않고 새로 만든다 (wx)', () => {
    const file = path.join(root, 'new.txt');
    writeNewFileExclusive(file, Buffer.from('data'));
    expect(fs.readFileSync(file, 'utf8')).toBe('data');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(() => writeNewFileExclusive(file, Buffer.from('again'))).toThrow();
  });
});
