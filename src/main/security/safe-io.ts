import fs from 'node:fs';
import { PathGuardError, assertRealPathInsideRoots, createPlatformApi } from './paths.js';

/**
 * 검사와 사용 사이에 링크가 바뀌는 symlink TOCTOU 를 좁히는 파일 열기 (v0.2.6).
 *
 * 보안 리뷰(디스콰이엇) 지적: realpath 로 검사한 뒤 그 경로를 열면, 그 사이에 링크를
 * 바꿔치기해 허용 폴더 밖 파일을 열게 만들 수 있습니다. 그래서:
 *   1) 가능한 플랫폼에서는 `O_NOFOLLOW` 로 마지막 구성요소가 링크면 열지 않습니다.
 *   2) 연 뒤에 fd 로 fstat 해서 "일반 파일"인지 확인합니다.
 *   3) 연 뒤 경로를 다시 realpath 해 허용 폴더 안인지 한 번 더 확인합니다.
 *   4) fd 가 가리키는 실제 파일(dev·ino)과 경로의 파일이 같은지 비교합니다.
 *      검사 중에 바뀌었으면 여기서 걸립니다.
 * 여전히 완전한 커널 수준 해결은 아니지만(파일시스템 트리 전체를 잠그지 않으므로),
 * 실제 공격 창을 "검사~open 사이"에서 "open 이후 즉시"로 줄이고, 바뀐 것이 확인되면
 * 내용을 읽기 전에 거부합니다. 테스트(tests/safe-io.test.ts)가 이 동작을 고정합니다.
 */

const O_NOFOLLOW = (fs.constants as Record<string, number>).O_NOFOLLOW;

function openFlags(platform: NodeJS.Platform, base: number, noFollow: boolean): number {
  if (!noFollow) return base;
  // Windows 에는 O_NOFOLLOW 가 없습니다(리디렉션도 다르게 동작) — 그래서 3)·4) 검사가 핵심입니다.
  if (platform === 'win32' || typeof O_NOFOLLOW !== 'number') return base;
  return base | O_NOFOLLOW;
}

function sameFile(a: fs.Stats, b: fs.Stats): boolean {
  // 파일 동일성은 dev·ino 로 판단합니다. 크기·mtime 은 읽는 중에 자라는 파일(로그 등)을
  // 잘못 거부할 수 있어 보지 않습니다. ino 를 못 주는 파일시스템(0)이면 이 검사는 건너뜁니다.
  if (a.ino === 0 || b.ino === 0) return true;
  return a.dev === b.dev && a.ino === b.ino;
}

export interface VerifiedFileHandle {
  fd: number;
  /** 실제(링크 해석 후) 경로 */
  realPath: string;
  size: number;
  mtimeMs: number;
  close(): void;
}

export interface OpenVerifiedOptions {
  platform?: NodeJS.Platform;
  /** realpath 재확인에 쓸 구현(테스트용) */
  realpath?: (p: string) => string;
  /** fd 로 읽는 fstat 구현(테스트용) */
  fstat?: (fd: number) => fs.Stats;
}

/**
 * 허용 폴더 안의 일반 파일을 TOCTOU 재확인과 함께 읽기용으로 엽니다.
 * 검증에 실패하면 fd 를 닫고 PathGuardError 를 던집니다.
 */
export function openVerifiedRead(
  target: string,
  roots: string[],
  options: OpenVerifiedOptions = {},
): VerifiedFileHandle {
  const platform = options.platform ?? process.platform;
  const realpath = options.realpath ?? ((p: string) => fs.realpathSync.native(p));
  const fstat = options.fstat ?? ((fd: number) => fs.fstatSync(fd));

  const fd = fs.openSync(target, openFlags(platform, fs.constants.O_RDONLY, true));
  let st: fs.Stats;
  try {
    st = fstat(fd);
    if (!st.isFile()) {
      throw new PathGuardError('invalid_path', '일반 파일만 읽을 수 있습니다.');
    }
    // 3) 연 뒤 다시 최종 경로를 확인 (검사 시점과 실제 대상이 같은지)
    let openedReal: string;
    try {
      openedReal = realpath(target);
    } catch {
      throw new PathGuardError('not_found', '파일이 검사 중에 사라졌거나 바뀌었습니다.');
    }
    assertRealPathInsideRoots(openedReal, roots, platform);
    // 4) 열린 파일과 경로의 파일이 같은 객체인지
    const atPath = fs.statSync(openedReal);
    if (!sameFile(st, atPath)) {
      throw new PathGuardError('outside_roots', '파일이 검사 중에 바뀌었습니다 (symlink 바꿔치기 의심).');
    }
    return {
      fd,
      realPath: openedReal,
      size: st.size,
      mtimeMs: st.mtimeMs,
      close: () => {
        try {
          fs.closeSync(fd);
        } catch {
          /* 이미 닫힘 */
        }
      },
    };
  } catch (error) {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
    throw error;
  }
}

/**
 * 쓰기 직전에 상위 폴더가 여전히 허용 폴더 안이고, 검사할 때와 같은 폴더인지 확인합니다.
 * (임시 파일을 만들 때와 rename 직전에 불러, 그 사이에 폴더 링크가 바뀌는 것을 잡습니다)
 */
export function assertWritableDirectory(
  dir: string,
  roots: string[],
  options: { platform?: NodeJS.Platform; expectedReal?: string } = {},
): string {
  const platform = options.platform ?? process.platform;
  let realDir: string;
  try {
    realDir = fs.realpathSync.native(dir);
  } catch {
    throw new PathGuardError('not_found', '상위 폴더를 찾을 수 없습니다.');
  }
  assertRealPathInsideRoots(realDir, roots, platform);
  if (options.expectedReal && options.expectedReal !== realDir) {
    throw new PathGuardError('outside_roots', '상위 폴더가 검사 중에 바뀌었습니다 (symlink 바꿔치기 의심).');
  }
  return realDir;
}

/**
 * 새 파일을 만들 때 기존 링크·파일을 따라가지 않도록 `wx`(O_CREAT|O_EXCL)로 씁니다.
 * 임시 파일 이름은 매번 새 UUID 라 충돌하지 않고, 경로가 링크면 EEXIST 로 실패합니다.
 */
export function writeNewFileExclusive(file: string, data: Buffer | string, mode = 0o600): void {
  fs.writeFileSync(file, data, { flag: 'wx', mode });
}

/** 대상 경로가 링크면(덮어쓰기 전) 허용 폴더 밖으로 이어지는지 확인합니다. */
export function assertExistingTargetSafe(
  target: string,
  roots: string[],
  options: { platform?: NodeJS.Platform } = {},
): void {
  const platform = options.platform ?? process.platform;
  const api = createPlatformApi(platform);
  if (!api.exists(target)) return;
  const real = api.realpath(target);
  assertRealPathInsideRoots(real, roots, platform);
}

/** 디렉터리 안에서 같은 이름의 항목이 실제로 있는지 (rename 전 확인용) */
