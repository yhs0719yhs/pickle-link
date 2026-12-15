import path from 'node:path';
import { stripWindowsNamespace } from './win-path.js';

/** Directory / file names that must never be exposed through the bridge. */
const BLOCKED_SEGMENTS = new Set(
  [
    '.ssh',
    '.aws',
    '.gnupg',
    '.kube',
    '.docker',
    '.azure',
    '.password-store',
    '.git-credentials',
    'keychains',
    'system32',
    'syswow64',
    'config.msi',
    'ntuser.dat',
    'login data',
    'login data for account',
    'cookies',
    'cookies-journal',
    'web data',
    'local state',
    'key4.db',
    'key3.db',
    'logins.json',
    'cert9.db',
  ].map((s) => s.toLowerCase()),
);

/** File names that hold credentials, blocked wherever they appear. */
const BLOCKED_FILES = new Set(
  [
    '.npmrc',
    '.pypirc',
    '.netrc',
    '_netrc',
    '.git-credentials',
    'id_rsa',
    'id_dsa',
    'id_ecdsa',
    'id_ed25519',
    'id_rsa.pub',
    'credentials',
    'application_default_credentials.json',
    'service-account.json',
    'secrets.json',
    'shadow',
    'gshadow',
    'master.key',
    'credentials.xml',
  ].map((s) => s.toLowerCase()),
);

const BLOCKED_PREFIXES_POSIX = ['/etc', '/root', '/proc', '/sys', '/dev', '/boot', '/private/etc', '/private/var/db', '/var/db'];

const BLOCKED_PREFIXES_DARWIN = ['/system', '/library/keychains', '/private/var/db', '/var/db'];

const BLOCKED_WIN_ROOTS = ['c:\\windows', 'c:\\programdata\\microsoft\\crypto', 'c:\\$recycle.bin'];

function cleanSegments(input: string, platform: NodeJS.Platform = process.platform): string[] {
  return stripWindowsNamespace(input)
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => (platform === 'win32' ? s.replace(/[. ]+$/, '') : s))
    .filter((s) => s.length > 0)
    .map((s) => s.toLowerCase());
}

function normalizeForCompare(input: string, platform: NodeJS.Platform = process.platform): string {
  const raw = stripWindowsNamespace(input).replace(/\\/g, '/');
  const segments = raw
    .split('/')
    .map((s) => (platform === 'win32' ? s.replace(/[. ]+$/, '') : s))
    .filter((s) => s.length > 0)
    .map((s) => s.toLowerCase());
  const joined = segments.join('/');
  return raw.startsWith('/') ? `/${joined}` : joined;
}

/**
 * True when the absolute path points at credentials, OS internals or another
 * place the bridge must keep closed, regardless of which allowed folder contains it.
 */
export function isSensitivePath(absPath: string, platform: NodeJS.Platform = process.platform): boolean {
  const normalized = absPath.replace(/\\/g, '/');
  const segments = cleanSegments(normalized).map((s) => s.toLowerCase());
  if (segments.length === 0) return true;

  const baseName = segments[segments.length - 1] ?? '';
  if (BLOCKED_FILES.has(baseName)) return true;

  for (const seg of segments) {
    if (BLOCKED_SEGMENTS.has(seg)) return true;
  }

  // Chrome/Edge/Firefox "User Data" profiles hold cookies and saved passwords.
  if (segments.includes('user data') && (segments.includes('google') || segments.includes('microsoft') || segments.includes('brave') || segments.includes('opera'))) {
    return true;
  }

  if (platform === 'win32') {
    const lower = normalizeForCompare(absPath, platform);
    for (const prefix of BLOCKED_WIN_ROOTS) {
      if (lower === prefix || lower.startsWith(`${prefix}/`)) return true;
    }
    return false;
  }

  const lower = normalizeForCompare(absPath, platform);
  for (const prefix of BLOCKED_PREFIXES_POSIX) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) return true;
  }
  if (platform === 'darwin') {
    for (const prefix of BLOCKED_PREFIXES_DARWIN) {
      if (lower === prefix || lower.startsWith(`${prefix}/`)) return true;
    }
  }
  return false;
}

/** A root folder may not itself be (or sit inside) a sensitive location. */
export function isSensitiveRoot(absPath: string, platform: NodeJS.Platform = process.platform): boolean {
  if (isSensitivePath(absPath, platform)) return true;
  const segments = cleanSegments(absPath).map((s) => s.toLowerCase());
  // Home directory as a whole and filesystem roots are too broad to be safe defaults.
  if (platform === 'win32') {
    if (/^[a-z]:[\\/]?$/i.test(absPath.trim())) return true;
  } else if (absPath.trim() === '/' || absPath.trim() === '') {
    return true;
  }
  if (segments.includes('appdata') && segments.length <= 3) return true;
  return false;
}

export function relativeSegments(absPath: string): string[] {
  return path
    .normalize(absPath)
    .split(/[\\/]/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
}
