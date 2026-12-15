import fs from 'node:fs';
import path from 'node:path';
import { isSensitivePath } from './sensitive.js';
import { comparisonKey, isWindowsNamespacePath, stripWindowsNamespace } from './win-path.js';

export { comparisonKey, isWindowsNamespacePath, stripWindowsNamespace };

export type PathErrorCode = 'invalid_path' | 'outside_roots' | 'sensitive' | 'not_found' | 'no_roots';

export class PathGuardError extends Error {
  readonly code: PathErrorCode;

  constructor(code: PathErrorCode, message: string) {
    super(message);
    this.name = 'PathGuardError';
    this.code = code;
  }
}

export interface PlatformApi {
  platform: NodeJS.Platform;
  exists(p: string): boolean;
  realpath(p: string): string;
  isDirectory(p: string): boolean;
}

export function createPlatformApi(platform: NodeJS.Platform = process.platform): PlatformApi {
  return {
    platform,
    exists(p) {
      try {
        fs.lstatSync(p);
        return true;
      } catch {
        return false;
      }
    },
    realpath(p) {
      return fs.realpathSync.native(p);
    },
    isDirectory(p) {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
  };
}

const MAX_PATH_LENGTH = 4096;

function rootsRealpath(roots: string[]): string[] {
  return roots.map((root) => {
    try {
      return fs.realpathSync.native(root);
    } catch {
      return root;
    }
  });
}

/**
 * 이미 열린 파일 핸들의 실제 경로가 허용 폴더 안인지 다시 확인합니다.
 * (검사와 사용 사이에 링크가 바뀌는 TOCTOU 를 좁히기 위한 두 번째 검사)
 */
export function assertRealPathInsideRoots(
  realPath: string,
  roots: string[],
  platform: NodeJS.Platform = process.platform,
): string {
  const candidates = rootsRealpath(roots);
  if (!candidates.some((root) => isInside(root, realPath, platform))) {
    throw new PathGuardError('outside_roots', 'resolved path escapes the allowed folders (symlink or renamed path)');
  }
  return realPath;
}

/**
 * Decodes percent-encoding repeatedly so `%252e%252e` cannot smuggle `..` past
 * a single decode pass. Throws on malformed encoding or NUL/control bytes.
 */
export function normalizeRequestPath(input: string): string {
  if (typeof input !== 'string') throw new PathGuardError('invalid_path', 'path must be a string');
  let current = input;
  for (let pass = 0; pass < 4; pass += 1) {
    if (!current.includes('%')) break;
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch {
      break;
    }
  }
  if (current.length === 0) throw new PathGuardError('invalid_path', 'path is empty');
  if (current.length > MAX_PATH_LENGTH) throw new PathGuardError('invalid_path', 'path is too long');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(current)) throw new PathGuardError('invalid_path', 'path contains control characters');
  return current;
}

function pathLib(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function isInside(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const r = comparisonKey(root, platform);
  const t = comparisonKey(target, platform);
  if (r === '') return false;
  return t === r || t.startsWith(`${r}/`);
}

/**
 * Resolves a caller-supplied path into an absolute path that is proven to live
 * inside one of the allowed roots, after resolving symlinks on the deepest
 * existing ancestor. Throws PathGuardError otherwise.
 */
export function resolveSafePath(
  rawInput: string,
  roots: string[],
  options: { platform?: NodeJS.Platform; root?: string; api?: PlatformApi; allowSensitive?: boolean } = {},
): string {
  const platform = options.platform ?? process.platform;
  const api = options.api ?? createPlatformApi(platform);
  const lib = pathLib(platform);

  if (roots.length === 0) throw new PathGuardError('no_roots', '허용된 폴더가 없습니다. PickleLink에서 폴더를 먼저 추가하세요.');

  const input = normalizeRequestPath(rawInput);

  if (platform === 'win32' && isWindowsNamespacePath(input)) {
    throw new PathGuardError(
      'invalid_path',
      '\\?\ · \\.\ 같은 Windows 장치·네임스페이스 경로는 허용하지 않습니다. 일반 드라이브 경로를 쓰세요.',
    );
  }

  if (input.startsWith('~')) throw new PathGuardError('invalid_path', '~ 경로는 지원하지 않습니다. 절대 경로를 사용하세요.');

  const normalized = lib.normalize(input);
  const segments = normalized.split(/[\\/]+/);
  if (segments.some((s) => s === '..')) {
    throw new PathGuardError('outside_roots', 'path must not contain ".." segments');
  }

  let target: string;
  if (lib.isAbsolute(normalized)) {
    target = lib.normalize(normalized);
  } else {
    const base = options.root ?? roots[0];
    if (!base) throw new PathGuardError('no_roots', 'no root available');
    target = lib.resolve(base, normalized);
  }

  const rootIndex = roots.findIndex((root) => isInside(root, target, platform));
  if (rootIndex === -1) {
    throw new PathGuardError('outside_roots', 'path is outside the allowed folders');
  }
  const matchedRoot = roots[rootIndex] as string;

  if (!api.exists(matchedRoot)) {
    throw new PathGuardError('not_found', 'allowed folder does not exist anymore');
  }
  const realRoot = api.realpath(matchedRoot);

  // Walk up to the deepest existing ancestor and resolve symlinks there, then
  // re-attach the not-yet-existing tail and verify containment again.
  let probe = target;
  const tail: string[] = [];
  let guard = 0;
  while (!api.exists(probe) && guard < 128) {
    const parent = lib.dirname(probe);
    if (parent === probe) break;
    tail.unshift(lib.basename(probe));
    probe = parent;
    guard += 1;
  }
  const realProbe = api.exists(probe) ? api.realpath(probe) : realRoot;
  const realTarget = tail.length > 0 ? lib.join(realProbe, ...tail) : realProbe;

  const realMatchesRoot = isInside(realRoot, realTarget, platform) || roots.some((root) => root !== matchedRoot && isInside(api.exists(root) ? api.realpath(root) : root, realTarget, platform));
  if (!realMatchesRoot) {
    throw new PathGuardError('outside_roots', 'resolved path escapes the allowed folders (symlink)');
  }

  if (api.exists(target)) {
    const realResolved = api.realpath(target);
    const ok = isInside(realRoot, realResolved, platform) || roots.some((root) => root !== matchedRoot && api.exists(root) && isInside(api.realpath(root), realResolved, platform));
    if (!ok) throw new PathGuardError('outside_roots', 'resolved path escapes the allowed folders (symlink)');
  }

  if (options.allowSensitive !== true && isSensitivePath(realTarget, platform)) {
    throw new PathGuardError('sensitive', 'this location holds credentials or OS files and is blocked');
  }

  return realTarget;
}

export function assertRootAllowed(rootPath: string, platform: NodeJS.Platform = process.platform): string {
  const lib = pathLib(platform);
  const trimmed = rootPath.trim();
  if (!trimmed) throw new PathGuardError('invalid_path', 'empty root');
  if (!lib.isAbsolute(trimmed)) throw new PathGuardError('invalid_path', 'allowed folders must be absolute paths');
  const resolved = lib.resolve(trimmed);
  if (isSensitivePath(resolved, platform)) {
    throw new PathGuardError('sensitive', 'this folder holds credentials or OS files and cannot be shared');
  }
  return resolved;
}
