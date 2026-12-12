import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOKEN_PREFIX = 'pk_';
const TOKEN_BYTES = 32;

/** 256-bit base64url token, prefixed for easy recognition in logs and chats. */
export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Constant-time comparison of a presented token against a stored SHA-256 hex hash.
 * Never throws and never leaks length information beyond a false result.
 */
export function verifyToken(presented: unknown, expectedHash: string | null | undefined): boolean {
  if (typeof presented !== 'string') return false;
  if (presented.length === 0 || presented.length > 512) return false;
  if (!expectedHash || !/^[0-9a-f]{64}$/i.test(expectedHash)) return false;
  const got = Buffer.from(hashToken(presented), 'hex');
  const want = Buffer.from(expectedHash, 'hex');
  if (got.length !== want.length) return false;
  return timingSafeEqual(got, want);
}

/** Extracts a Bearer token from an Authorization header value, or null. */
export function extractBearer(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || raw.length > 600) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match && match[1] ? match[1] : null;
}
