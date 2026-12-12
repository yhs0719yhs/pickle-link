import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QuickTunnel } from '../src/main/cloudflared';

/**
 * cloudflared 를 흉내 내는 셸 스크립트로 QuickTunnel 의 폴백 동작을 검증합니다.
 * (v0.2.1 핫픽스: URL 이 먼저 찍힌 뒤 QUIC 이 죽어도 auto 로 다시 시도)
 */
const posix = process.platform !== 'win32';
let base = '';

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-tunnel-'));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function script(body: string): string {
  const file = path.join(base, 'cloudflared');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('조건을 기다리다 시간이 초과됐습니다.'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

describe.runIf(posix)('QuickTunnel 폴백', () => {
  it('URL 이 먼저 찍힌 뒤 QUIC 이 죽어도 auto 로 다시 시도한다', async () => {
    const file = script(
      [
        'case "$*" in',
        '  *"--protocol quic"*)',
        '    echo "INF |  https://fake-quic-test.trycloudflare.com  |"',
        '    echo "ERR failed to dial to edge with quic: i/o timeout" 1>&2',
        '    exit 1',
        '    ;;',
        '  *)',
        '    echo "INF |  https://fake-auto-test.trycloudflare.com  |"',
        '    exit 0',
        '    ;;',
        'esac',
      ].join('\n'),
    );

    const urls: string[] = [];
    const lost: string[] = [];
    const protocols: string[] = [];
    let exit: { code: number | null; error?: string } | null = null;

    const tunnel = new QuickTunnel();
    tunnel.start(
      file,
      'http://127.0.0.1:4587',
      {
        onUrl: (url) => urls.push(url),
        onUrlLost: (reason) => lost.push(reason),
        onProtocol: (protocol) => protocols.push(protocol),
        onExit: (code, error) => {
          exit = { code, error };
        },
      },
      { preferQuic: true },
    );

    await waitFor(() => exit !== null);
    expect(protocols).toEqual(['quic', 'auto']);
    expect(urls).toEqual(['https://fake-quic-test.trycloudflare.com', 'https://fake-auto-test.trycloudflare.com']);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toContain('code 1');
    const seen = exit as unknown as { code: number | null; error?: string };
    expect(seen.code).toBe(0);
    expect(tunnel.protocol).toBe('auto');
    expect(tunnel.url).toBe('https://fake-auto-test.trycloudflare.com');
  });

  it('기본값은 auto 이고 --protocol 없이 실행된다', async () => {
    const argsFile = path.join(base, 'args.txt');
    const file = script(
      [`echo "$@" > "${argsFile}"`, 'echo "INF |  https://fake-default-test.trycloudflare.com  |"', 'exit 0'].join('\n'),
    );

    const protocols: string[] = [];
    let exitCode: number | null | undefined;
    const tunnel = new QuickTunnel();
    tunnel.start(file, 'http://127.0.0.1:4587', {
      onProtocol: (protocol) => protocols.push(protocol),
      onExit: (code) => {
        exitCode = code;
      },
    });

    await waitFor(() => exitCode !== undefined);
    expect(protocols).toEqual(['auto']);
    expect(exitCode).toBe(0);
    const args = fs.readFileSync(argsFile, 'utf8').trim();
    expect(args).toContain('tunnel');
    expect(args).not.toContain('--protocol');
  });

  it('비정상 종료 시 마지막 stderr 줄을 오류 메시지에 함께 담는다', async () => {
    const file = script(
      [
        'echo "INF |  https://fake-tail-test.trycloudflare.com  |"',
        'echo "ERR failed to connect to edge: connection refused" 1>&2',
        'exit 1',
      ].join('\n'),
    );

    let message: string | undefined;
    let code: number | null | undefined;
    const tunnel = new QuickTunnel();
    tunnel.start(
      file,
      'http://127.0.0.1:4587',
      {
        onExit: (exitCode, error) => {
          code = exitCode;
          message = error;
        },
      },
      { preferQuic: false },
    );

    await waitFor(() => message !== undefined);
    expect(code).toBe(1);
    expect(message).toContain('code 1');
    expect(message).toContain('failed to connect to edge');
  });
});
