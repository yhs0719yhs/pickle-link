/**
 * Host 헤더 검사 (v0.2.6).
 *
 * 보안 리뷰(디스콰이엇) 지적: 로컬 API 가 127.0.0.1 에만 떠 있어도, 브라우저가
 * `evil.example` 을 127.0.0.1 로 해석하게 만들면(DNS 리바인딩) 그 페이지가
 * `Host: evil.example` 로 로컬 API 를 두드릴 수 있습니다. 그래서 우리가 아는
 * Host(루프백 + 현재 터널 주소)만 받고, 그 밖의 Host 는 421 로 거절합니다.
 */

/** 루프백으로 취급하는 호스트 이름 (포트 제외, 소문자) */
export const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]'];

/** Host 헤더에서 포트를 떼고 호스트 이름만 남깁니다. IPv6 는 대괄호를 유지합니다. */
export function hostnameFromHostHeader(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
  const trimmed = String(value).trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  const colon = trimmed.lastIndexOf(':');
  if (colon > -1 && trimmed.indexOf(':') === colon) return trimmed.slice(0, colon);
  return trimmed;
}

export function isLoopbackHostname(hostname: string): boolean {
  const name = String(hostname ?? '').trim().toLowerCase();
  return LOOPBACK_HOSTNAMES.includes(name) || name === '::1';
}

/** URL 문자열에서 호스트 이름(소문자, 포트 없음)을 뽑습니다. 실패하면 ''. */
export function hostnameFromUrl(url: string): string {
  const value = String(url ?? '').trim();
  if (!value) return '';
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** 받아들일 Host 집합 (루프백 + 우리 터널 주소) */
export function isAllowedHost(
  rawHostHeader: string | string[] | undefined,
  allowed: Iterable<string>,
): boolean {
  const name = hostnameFromHostHeader(rawHostHeader);
  // Host 헤더가 없는 클라이언트(HTTP/1.0)는 로컬 프로세스뿐이므로 통과시킵니다.
  if (!name) return true;
  if (isLoopbackHostname(name)) return true;
  for (const entry of allowed) {
    if (String(entry).toLowerCase() === name) return true;
  }
  return false;
}
