/**
 * Windows 경로 별칭 정규화 (v0.2.6).
 *
 * 보안 리뷰(디스콰이엇)에서 지적된 두 가지를 다룹니다.
 *  - `\\?\C:\...`, `\\.\C:\...` 같은 네임스페이스·장치 경로는 OS 가 `..` 해석과
 *    정규화를 건너뛰기 때문에, 문자열 접두사 비교로 만든 검사 자체를 우회할 수 있습니다.
 *    (실제로 realpath 는 긴 경로에서 `\\?\` 접두사를 붙여 돌려주므로, 우리 쪽 비교도
 *    이 표기를 흡수해야 같은 폴더를 같은 폴더로 봅니다.)
 *  - Windows 는 대소문자를 구분하지 않고 이름 끝의 점·공백도 무시하므로,
 *    문자열 비교는 소문자·구분자 통일·끝 점/공백 제거 뒤에 해야 합니다.
 *
 * 8.3 단축명(`ADMINI~1`)은 파일시스템이 만든 별칭이라 문자열만으로 풀 수 없습니다.
 * 그래서 resolveSafePath 는 실제로 존재하는 부분을 realpath(Windows 는
 * GetFinalPathNameByHandle)로 **긴 이름**으로 바꾼 뒤 비교합니다. 여기서는 그 결과의
 * 표기 차이(`\\?\` 접두사·대소문자·끝 점/공백·구분자)만 흡수합니다.
 */

/** Windows 네임스페이스·장치 경로인지 (`\\?\C:\...`, `\\.\C:\...`, `\\?\UNC\...) */
export function isWindowsNamespacePath(p: string): boolean {
  return /^[\\/]{2}[?.][\\/]/.test(p);
}

/** `\\?\C:\x` → `C:\x`, `\\?\UNC\srv\share` → `\\srv\share` */
export function stripWindowsNamespace(p: string): string {
  if (!isWindowsNamespacePath(p)) return p;
  if (/^[\\/]{2}\?[\\/]UNC[\\/]/i.test(p)) return p.replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, '\\\\');
  return p.replace(/^[\\/]{2}[?.][\\/]/, '');
}

/**
 * 비교용 경로 키: 네임스페이스 접두사 제거 → 구분자 `/` 통일 → (win32) 세그먼트 끝 점·공백 제거
 * → (win32·darwin) 소문자화 → 끝 구분자 제거.
 */
export function comparisonKey(p: string, platform: NodeJS.Platform = process.platform): string {
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const trimSegments = platform === 'win32';
  const unified = stripWindowsNamespace(p).replace(/\\/g, '/');
  const segments = trimSegments
    ? unified.split('/').map((segment) => (segment.length > 1 ? segment.replace(/[. ]+$/, '') : segment))
    : unified.split('/');
  const joined = segments.join('/').replace(/\/+$/, '');
  return caseInsensitive ? joined.toLowerCase() : joined;
}
