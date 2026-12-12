import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PathGuardError, isInside, resolveSafePath } from '../src/main/security/paths';

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-paths-'));
  root = path.join(base, 'shared');
  outside = path.join(base, 'private');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('resolveSafePath', () => {
  it('허용 폴더 안의 상대 경로를 절대 경로로 만든다', () => {
    const p = resolveSafePath('hello.txt', [root]);
    expect(p).toBe(path.join(fs.realpathSync(root), 'hello.txt'));
  });

  it('허용 폴더 자체(.)와 하위 폴더를 허용한다', () => {
    expect(resolveSafePath('.', [root])).toBe(fs.realpathSync(root));
    expect(resolveSafePath('sub', [root])).toBe(path.join(fs.realpathSync(root), 'sub'));
  });

  it('.. 탈출을 거부한다', () => {
    expect(() => resolveSafePath('../private/secret.txt', [root])).toThrow(PathGuardError);
    try {
      resolveSafePath('../private/secret.txt', [root]);
    } catch (error) {
      expect((error as PathGuardError).code).toBe('outside_roots');
    }
  });

  it('중간에 섞인 .. 도 정규화 후 거부한다', () => {
    expect(() => resolveSafePath('sub/../../private/secret.txt', [root])).toThrow(/\.\./);
  });

  it('URL 인코딩과 이중 인코딩 우회를 막는다', () => {
    expect(() => resolveSafePath('%2e%2e%2fprivate%2fsecret.txt', [root])).toThrow(PathGuardError);
    expect(() => resolveSafePath('%252e%252e%252fprivate%252fsecret.txt', [root])).toThrow(PathGuardError);
  });

  it('허용 폴더 밖의 절대 경로를 거부한다', () => {
    expect(() => resolveSafePath(path.join(outside, 'secret.txt'), [root])).toThrow(/outside/);
  });

  it('비슷한 접두사(shared2)로 위장한 경로를 거부한다', () => {
    const sibling = `${root}2`;
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, 'x.txt'), 'x');
    expect(() => resolveSafePath(path.join(sibling, 'x.txt'), [root])).toThrow(/outside/);
  });

  it('심볼릭 링크 탈출을 거부한다', () => {
    const link = path.join(root, 'link');
    fs.symlinkSync(outside, link, 'dir');
    expect(() => resolveSafePath('link/secret.txt', [root])).toThrow(/symlink|outside/);
    // 아직 없는 파일을 심볼릭 링크 너머에 쓰려는 경우도 거부
    expect(() => resolveSafePath('link/new.txt', [root])).toThrow(/symlink|outside/);
  });

  it('NUL 문자와 제어 문자를 거부한다', () => {
    expect(() => resolveSafePath('hello\u0000.txt', [root])).toThrow(/control|invalid/);
    expect(() => resolveSafePath('hello\n.txt', [root])).toThrow(/control|invalid/);
  });

  it('~ 경로 확장을 거부한다', () => {
    expect(() => resolveSafePath('~/.ssh/id_rsa', [root])).toThrow(PathGuardError);
  });

  it('허용 폴더가 없으면 거부한다', () => {
    expect(() => resolveSafePath('hello.txt', [])).toThrow(/허용/);
  });

  it('민감 경로(.ssh)를 차단한다', () => {
    fs.mkdirSync(path.join(root, '.ssh'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ssh', 'id_rsa'), 'PRIVATE');
    expect(() => resolveSafePath('.ssh/id_rsa', [root])).toThrow(/credentials|blocked/);
  });

  it('.npmrc 같은 자격증명 파일을 차단한다', () => {
    fs.writeFileSync(path.join(root, '.npmrc'), '//registry:_authToken=abc');
    expect(() => resolveSafePath('.npmrc', [root])).toThrow(/credentials|blocked/);
  });

  it('여러 루트 중 하나에 속하면 허용한다', () => {
    const other = path.join(base, 'other');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'a.txt'), 'a');
    expect(resolveSafePath(path.join(other, 'a.txt'), [root, other])).toBe(path.join(fs.realpathSync(other), 'a.txt'));
  });
});

describe('isInside', () => {
  it('경계 문자를 지킨다', () => {
    expect(isInside('/a/b', '/a/b/c', 'linux')).toBe(true);
    expect(isInside('/a/b', '/a/bc', 'linux')).toBe(false);
    expect(isInside('/a/b', '/a/b', 'linux')).toBe(true);
  });

  it('Windows는 대소문자를 구분하지 않는다', () => {
    expect(isInside('C:\\Users\\Hyeon', 'c:\\users\\hyeon\\Docs', 'win32')).toBe(true);
    expect(isInside('C:\\Users\\Hyeon', 'C:\\Users\\Hyeon2', 'win32')).toBe(false);
  });
});
