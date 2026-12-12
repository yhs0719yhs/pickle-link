import { describe, expect, it } from 'vitest';
import { extractBearer, generateToken, hashToken, verifyToken } from '../src/main/security/token';

describe('token', () => {
  it('고엔트로피 토큰을 만든다 (pk_ + 43자 base64url)', () => {
    const token = generateToken();
    expect(token.startsWith('pk_')).toBe(true);
    expect(token.length).toBeGreaterThan(40);
    expect(/^pk_[A-Za-z0-9_-]+$/.test(token)).toBe(true);
    expect(generateToken()).not.toBe(token);
  });

  it('SHA-256 해시를 16진수로 만든다', () => {
    expect(hashToken('abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken('abc')).toBe(hashToken('abc'));
  });

  it('올바른 토큰만 통과시킨다', () => {
    const token = generateToken();
    const hash = hashToken(token);
    expect(verifyToken(token, hash)).toBe(true);
    expect(verifyToken(`${token}x`, hash)).toBe(false);
    expect(verifyToken('', hash)).toBe(false);
    expect(verifyToken(token, null)).toBe(false);
    expect(verifyToken(token, 'not-a-hash')).toBe(false);
    expect(verifyToken(undefined, hash)).toBe(false);
  });

  it('Authorization 헤더에서 Bearer 토큰을 꺼낸다', () => {
    expect(extractBearer('Bearer pk_abc')).toBe('pk_abc');
    expect(extractBearer('bearer pk_abc')).toBe('pk_abc');
    expect(extractBearer('Basic abc')).toBeNull();
    expect(extractBearer(undefined)).toBeNull();
    expect(extractBearer('Bearer')).toBeNull();
    expect(extractBearer(['Bearer pk_abc', 'Bearer pad'])).toBe('pk_abc');
  });
});
