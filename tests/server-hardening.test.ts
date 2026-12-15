import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeServer } from '../src/main/bridge/server';
import { generateToken } from '../src/main/security/token';

/**
 * v0.2.6 — 디스콰이엇 보안 댓글 ③·④ 대응.
 *
 * ③ 토큰은 Authorization 헤더로만 받고(쿼리 금지), Host 헤더가 우리 주소인지 확인해
 *    DNS 리바인딩을 막는다.
 * ④ 로컬 API 는 127.0.0.1 에만 바인딩한다 (`0.0.0.0` 요청도 무시).
 */

let base: string;
let root: string;
let server: BridgeServer;
let token: string;

interface RawResponse {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

/** Host 헤더를 마음대로 정할 수 있게 raw http 로 요청합니다(fetch 는 Host 를 못 바꿈). */
function raw(
  pathname: string,
  options: { host?: string; authorization?: string; method?: string; port?: number } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.host) headers.host = options.host;
    if (options.authorization) headers.authorization = options.authorization;
    const request = http.request(
      {
        host: '127.0.0.1',
        port: options.port ?? server.port,
        path: pathname,
        method: options.method ?? 'GET',
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(chunk as Buffer));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: response.headers,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-host-'));
  root = path.join(base, 'shared');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello picklelink');
  token = generateToken();
  server = new BridgeServer({ port: 0, token, roots: [root], deviceName: 'test-pc' });
  await server.start();
});

afterEach(async () => {
  await server.stop();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('로컬 서버 바인딩', () => {
  it('127.0.0.1 에만 바인딩한다', () => {
    expect(server.listeningAddress).toBe('127.0.0.1');
    expect(server.localUrl.startsWith('http://127.0.0.1:')).toBe(true);
  });

  it('0.0.0.0 을 넘겨도 루프백으로 고정한다', async () => {
    const other = new BridgeServer({ port: 0, host: '0.0.0.0', token, roots: [root] });
    await other.start();
    try {
      expect(other.listeningAddress).toBe('127.0.0.1');
    } finally {
      await other.stop();
    }
  });
});

describe('Host 헤더 검사 (DNS 리바인딩)', () => {
  it('루프백 Host 는 통과한다', async () => {
    const res = await raw('/api/info', { host: `127.0.0.1:${server.port}`, authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);

    const localhost = await raw('/api/info', { host: `localhost:${server.port}`, authorization: `Bearer ${token}` });
    expect(localhost.status).toBe(200);
  });

  it('모르는 Host 는 인증 전에 421 로 거부한다', async () => {
    const res = await raw('/api/info', { host: 'evil.example', authorization: `Bearer ${token}` });
    expect(res.status).toBe(421);
    expect(JSON.parse(res.body).error).toBe('bad_host');
  });

  it('/health 도 모르는 Host 에는 응답하지 않는다', async () => {
    const res = await raw('/health', { host: 'attacker.test' });
    expect(res.status).toBe(421);
  });

  it('터널 주소는 연결되면 허용된다', async () => {
    server.allowTunnelHost('https://pc-demo.trycloudflare.com');
    const res = await raw('/api/info', { host: 'pc-demo.trycloudflare.com', authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
  });

  it('setPublicUrl 로 들어온 터널 주소도 허용 목록에 들어간다', async () => {
    server.setPublicUrl('https://desktop-demo.tail1234.ts.net');
    const res = await raw('/api/info', { host: 'desktop-demo.tail1234.ts.net', authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect(server.allowedHostnames).toContain('desktop-demo.tail1234.ts.net');
  });

  it('포트만 다른 같은 이름은 같은 호스트로 본다', async () => {
    server.allowTunnelHost('https://pc-demo.trycloudflare.com');
    const res = await raw('/api/info', { host: 'pc-demo.trycloudflare.com:443', authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
  });
});

describe('토큰은 Authorization 헤더로만', () => {
  it('쿼리 파라미터로 보낸 토큰은 인정하지 않는다', async () => {
    const res = await raw(`/api/info?token=${encodeURIComponent(token)}`, { authorization: undefined });
    expect(res.status).toBe(401);
  });

  it('다른 헤더(X-PickleLink-Token)로 보낸 토큰도 인정하지 않는다', async () => {
    const value = await new Promise<number>((resolve, reject) => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/api/info',
          headers: { 'x-picklelink-token': token },
        },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode ?? 0));
        },
      );
      request.on('error', reject);
      request.end();
    });
    expect(value).toBe(401);
  });

  it('Authorization 헤더면 통과한다', async () => {
    const res = await raw('/api/info', { authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).app).toBe('PickleLink');
  });
});

describe('파일 읽기 경로 (TOCTOU 재확인 포함)', () => {
  it('일반 파일은 그대로 읽힌다', async () => {
    const res = await raw(`/api/files/read?path=${encodeURIComponent(path.join(root, 'hello.txt'))}`, {
      authorization: `Bearer ${token}`,
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).content).toBe('hello picklelink');
  });

  it.runIf(process.platform !== 'win32')('심볼릭 링크로 허용 폴더를 벗어난 파일은 403', async () => {
    const outside = path.join(base, 'private');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'esc.txt'));
    const res = await raw(`/api/files/read?path=${encodeURIComponent(path.join(root, 'esc.txt'))}`, {
      authorization: `Bearer ${token}`,
    });
    expect([403, 404]).toContain(res.status);
    expect(res.body).not.toContain('TOP SECRET');
  });
});
