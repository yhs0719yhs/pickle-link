import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface FindOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  extraDirs?: string[];
}

export interface FoundCloudflared {
  found: boolean;
  path?: string;
  source?: 'env' | 'path' | 'appdata' | 'common';
}

const BINARY = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

function candidates(options: FindOptions): Array<{ file: string; source: 'env' | 'path' | 'appdata' | 'common' }> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const bin = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const list: Array<{ file: string; source: 'env' | 'path' | 'appdata' | 'common' }> = [];

  const explicit = platform === 'win32' ? env.PICKLELINK_CLOUDFLARED : env.PICKLELINK_CLOUDFLARED;
  if (explicit) list.push({ file: explicit, source: 'env' });

  const pathDirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) list.push({ file: path.join(dir, bin), source: 'path' });

  for (const dir of options.extraDirs ?? []) list.push({ file: path.join(dir, bin), source: 'appdata' });

  if (platform === 'win32') {
    const programFiles = env['ProgramFiles'] ?? 'C:\\Program Files';
    list.push({ file: path.join(programFiles, 'cloudflared', 'cloudflared.exe'), source: 'common' });
    const localAppData = env.LOCALAPPDATA;
    if (localAppData) list.push({ file: path.join(localAppData, 'cloudflared', 'cloudflared.exe'), source: 'common' });
  } else {
    for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/snap/bin']) {
      list.push({ file: path.join(dir, 'cloudflared'), source: 'common' });
    }
    if (env.HOME) list.push({ file: path.join(env.HOME, '.local', 'bin', 'cloudflared'), source: 'common' });
  }
  return list;
}

export function findCloudflared(options: FindOptions = {}): FoundCloudflared {
  for (const candidate of candidates(options)) {
    try {
      const stat = fs.statSync(candidate.file);
      if (stat.isFile()) return { found: true, path: candidate.file, source: candidate.source };
    } catch {
      /* keep looking */
    }
  }
  return { found: false };
}

export function cloudflaredDownloadUrl(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const base = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
  if (platform === 'win32') {
    return arch === 'arm64' ? `${base}/cloudflared-windows-arm64.exe` : `${base}/cloudflared-windows-amd64.exe`;
  }
  if (platform === 'darwin') {
    return arch === 'arm64' ? `${base}/cloudflared-darwin-arm64.tgz` : `${base}/cloudflared-darwin-amd64.tgz`;
  }
  if (arch === 'arm64') return `${base}/cloudflared-linux-arm64`;
  if (arch === 'arm') return `${base}/cloudflared-linux-arm`;
  return `${base}/cloudflared-linux-amd64`;
}

export interface DownloadOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (receivedBytes: number, totalBytes: number | null) => void;
  fetchImpl?: typeof fetch;
}

/** Downloads the official cloudflared binary into `destDir` and returns its path. */
export async function downloadCloudflared(destDir: string, options: DownloadOptions = {}): Promise<string> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const doFetch = options.fetchImpl ?? fetch;
  await fsp.mkdir(destDir, { recursive: true });
  const url = cloudflaredDownloadUrl(platform, arch);
  const isTgz = url.endsWith('.tgz');
  const binaryName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const target = path.join(destDir, binaryName);
  const tmp = `${target}.download`;

  const response = await doFetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`cloudflared 다운로드 실패 (HTTP ${response.status})`);
  const totalHeader = response.headers.get('content-length');
  const total = totalHeader ? Number(totalHeader) : null;
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      options.onProgress?.(received, total);
    }
  }
  const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  await fsp.writeFile(tmp, buffer, { mode: 0o755 });

  if (isTgz) {
    // macOS ships a .tgz containing the plain binary.
    const tar = spawn('tar', ['-xzf', tmp, '-C', destDir], { windowsHide: true });
    await new Promise<void>((resolve, reject) => {
      tar.on('error', reject);
      tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
    });
    await fsp.rm(tmp, { force: true });
    // The archive extracts as "cloudflared".
    const extracted = path.join(destDir, 'cloudflared');
    if (!fs.existsSync(extracted) && fs.existsSync(target)) return target;
    if (fs.existsSync(extracted)) {
      await fsp.chmod(extracted, 0o755).catch(() => undefined);
      if (extracted !== target) await fsp.rename(extracted, target);
    }
    return target;
  }

  await fsp.rename(tmp, target);
  if (platform !== 'win32') await fsp.chmod(target, 0o755).catch(() => undefined);
  return target;
}

export function parseTunnelUrl(line: string): string | null {
  const match = /https:\/\/(?:[a-z0-9-]+\.)?trycloudflare\.com/i.exec(line);
  return match ? match[0] : null;
}

export interface QuickTunnelHandlers {
  onUrl?: (url: string) => void;
  onLine?: (line: string) => void;
  onExit?: (code: number | null, error?: string) => void;
}

export class QuickTunnel {
  private child: ChildProcessWithoutNullStreams | null = null;
  private publicUrl = '';
  private buffer = '';

  get url(): string {
    return this.publicUrl;
  }

  get running(): boolean {
    return this.child !== null;
  }

  start(binaryPath: string, localUrl: string, handlers: QuickTunnelHandlers = {}): void {
    if (this.child) return;
    this.publicUrl = '';
    this.buffer = '';
    const child = spawn(binaryPath, ['tunnel', '--url', localUrl, '--no-autoupdate', '--loglevel', 'info'], {
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' },
    }) as ChildProcessWithoutNullStreams;
    this.child = child;

    const handle = (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        handlers.onLine?.(line);
        if (!this.publicUrl) {
          const url = parseTunnelUrl(line);
          if (url) {
            this.publicUrl = url;
            handlers.onUrl?.(url);
          }
        }
      }
    };

    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', (error) => {
      this.child = null;
      handlers.onExit?.(null, error.message);
    });
    child.on('close', (code) => {
      this.child = null;
      handlers.onExit?.(code);
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once('close', done);
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        child.kill('SIGTERM');
      }
      setTimeout(() => {
        if (child.pid && child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
        resolve();
      }, 3_000);
    });
    this.publicUrl = '';
  }
}
