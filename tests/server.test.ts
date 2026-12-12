import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeServer } from '../src/main/bridge/server';
import { generateToken } from '../src/main/security/token';

let base: string;
let root: string;
let outside: string;
let server: BridgeServer;
let token: string;

async function req(
  pathname: string,
  init: RequestInit = {},
  useToken: string | null = token,
): Promise<{ status: number; body: any }> {
  const headers = new Headers(init.headers);
  if (useToken) headers.set('authorization', `Bearer ${useToken}`);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await fetch(`http://127.0.0.1:${server.port}${pathname}`, { ...init, headers });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* plain text */
  }
  return { status: res.status, body };
}

const json = (value: unknown) => JSON.stringify(value);
const q = (p: string) => encodeURIComponent(p);

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-bridge-'));
  root = path.join(base, 'shared');
  outside = path.join(base, 'private');
  fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello picklelink');
  fs.writeFileSync(path.join(root, 'notes', 'todo.md'), '- [ ] 테스트\n- 피클 링크 작업');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');

  token = generateToken();
  server = new BridgeServer({
    port: 0,
    token,
    roots: [root],
    execMode: 'off',
    deviceName: 'test-pc',
    version: '0.1.0-test',
  });
  await server.start();
});

afterEach(async () => {
  await server.stop();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('인증', () => {
  it('/health 는 인증 없이 200', async () => {
    const res = await req('/health', {}, null);
    expect(res.status).toBe(200);
    expect(res.body.app).toBe('PickleLink');
  });

  it('/api/* 는 토큰이 없으면 401', async () => {
    const res = await req('/api/info', {}, null);
    expect(res.status).toBe(401);
  });

  it('틀린 토큰은 401', async () => {
    const res = await req('/api/info', {}, 'pk_wrong_token_value');
    expect(res.status).toBe(401);
  });

  it('올바른 토큰은 200 이고 기기·폴더 정보를 준다', async () => {
    const res = await req('/api/info');
    expect(res.status).toBe(200);
    expect(res.body.deviceName).toBe('test-pc');
    expect(res.body.execMode).toBe('off');
    expect(res.body.allowedRoots[0].path).toBe(fs.realpathSync(root));
  });

  it('토큰 재발급 후 기존 토큰은 즉시 무효', async () => {
    const old = token;
    const fresh = server.rotateToken();
    expect((await req('/api/info', {}, old)).status).toBe(401);
    expect((await req('/api/info', {}, fresh)).status).toBe(200);
  });

  it('긴급 차단(revoke) 후 어떤 토큰도 통과하지 못한다', async () => {
    const before = token;
    server.revokeToken();
    expect((await req('/api/info', {}, before)).status).toBe(401);
    expect((await req('/api/info', {}, server.currentToken)).status).toBe(401);
  });
});

describe('파일 API', () => {
  it('폴더 목록을 준다', async () => {
    const res = await req(`/api/files/list?path=${q(root)}`);
    expect(res.status).toBe(200);
    const names = res.body.entries.map((e: { name: string }) => e.name);
    expect(names).toContain('hello.txt');
    expect(names).toContain('notes');
    expect(res.body.entries.find((e: { name: string }) => e.name === 'notes').type).toBe('dir');
  });

  it('파일을 읽는다 (utf8)', async () => {
    const res = await req(`/api/files/read?path=${q(path.join(root, 'hello.txt'))}`);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe('hello picklelink');
    expect(res.body.encoding).toBe('utf8');
  });

  it('base64 인코딩으로 읽는다', async () => {
    const res = await req(`/api/files/read?path=${q(path.join(root, 'hello.txt'))}&encoding=base64`);
    expect(res.status).toBe(200);
    expect(Buffer.from(res.body.content, 'base64').toString('utf8')).toBe('hello picklelink');
  });

  it('파일을 쓰고 새로 만든다 (상위 폴더 자동 생성)', async () => {
    const target = path.join(root, 'new', 'deep', 'memo.txt');
    const res = await req('/api/files/write', {
      method: 'POST',
      body: json({ path: target, content: '피클이 씀' }),
    });
    expect(res.status).toBe(201);
    expect(fs.readFileSync(target, 'utf8')).toBe('피클이 씀');
    expect(res.body.created).toBe(true);

    const overwrite = await req('/api/files/write', {
      method: 'POST',
      body: json({ path: target, content: '다시 씀' }),
    });
    expect(overwrite.status).toBe(200);
    expect(fs.readFileSync(target, 'utf8')).toBe('다시 씀');
  });

  it('base64 내용을 디코딩해 쓴다', async () => {
    const target = path.join(root, 'binary.bin');
    const b64 = Buffer.from([0, 1, 2, 255]).toString('base64');
    const res = await req('/api/files/write', {
      method: 'POST',
      body: json({ path: target, content: b64, encoding: 'base64' }),
    });
    expect(res.status).toBe(201);
    expect([...fs.readFileSync(target)]).toEqual([0, 1, 2, 255]);
  });

  it('허용 폴더 밖 쓰기를 403으로 막고 파일을 만들지 않는다', async () => {
    const target = path.join(outside, 'evil.txt');
    const res = await req('/api/files/write', { method: 'POST', body: json({ path: target, content: 'x' }) });
    expect(res.status).toBe(403);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('.. 탈출 읽기를 403으로 막는다', async () => {
    const res = await req(`/api/files/read?path=${q('../private/secret.txt')}`);
    expect(res.status).toBe(403);
  });

  it('인코딩 우회(%2e%2e)를 403으로 막는다', async () => {
    const res = await req('/api/files/read?path=%2e%2e%2fprivate%2fsecret.txt');
    expect(res.status).toBe(403);
  });

  it('허용 폴더 안의 .ssh 는 차단하고 목록에서도 숨긴다', async () => {
    fs.mkdirSync(path.join(root, '.ssh'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ssh', 'id_rsa'), 'PRIVATE KEY');
    const read = await req(`/api/files/read?path=${q(path.join(root, '.ssh', 'id_rsa'))}`);
    expect(read.status).toBe(403);
    const list = await req(`/api/files/list?path=${q(root)}`);
    expect(list.body.entries.map((e: { name: string }) => e.name)).not.toContain('.ssh');
  });

  it('심볼릭 링크로 빠져나가는 읽기를 403으로 막는다', async () => {
    fs.symlinkSync(outside, path.join(root, 'escape'), 'dir');
    const res = await req(`/api/files/read?path=${q(path.join(root, 'escape', 'secret.txt'))}`);
    expect(res.status).toBe(403);
  });

  it('존재하지 않는 파일은 404', async () => {
    const res = await req(`/api/files/read?path=${q(path.join(root, 'nope.txt'))}`);
    expect(res.status).toBe(404);
  });

  it('파일 이름과 내용을 검색한다', async () => {
    const byName = await req(`/api/files/search?q=hello&mode=name&path=${q(root)}`);
    expect(byName.status).toBe(200);
    expect(byName.body.results[0].name).toBe('hello.txt');

    const byContent = await req(`/api/files/search?q=${q('피클 링크')}&mode=content&path=${q(root)}`);
    expect(byContent.status).toBe(200);
    expect(byContent.body.results.some((r: { name: string }) => r.name === 'todo.md')).toBe(true);
    expect(byContent.body.results[0].line).toBeGreaterThan(0);
  });

  it('검색이 허용 폴더 밖으로 나가지 않는다', async () => {
    const res = await req(`/api/files/search?q=TOP&path=${q(outside)}`);
    expect(res.status).toBe(403);
  });
});

describe('명령 실행', () => {
  it('꺼짐(off)일 때는 403', async () => {
    const res = await req('/api/exec', { method: 'POST', body: json({ command: 'echo hi' }) });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('exec_disabled');
  });

  it('자동 모드에서는 허용 폴더에서 실행한다', async () => {
    server.setExecMode('auto');
    const res = await req('/api/exec', { method: 'POST', body: json({ command: 'echo hello-from-pickle' }) });
    expect(res.status).toBe(200);
    expect(res.body.stdout).toContain('hello-from-pickle');
    expect(res.body.cwd).toBe(fs.realpathSync(root));
  });

  it('자동 모드에서도 허용 폴더 밖 cwd 는 403', async () => {
    server.setExecMode('auto');
    const res = await req('/api/exec', { method: 'POST', body: json({ command: 'echo hi', cwd: outside }) });
    expect(res.status).toBe(403);
  });

  it('승인 모드에서 사용자가 승인하면 실행한다', async () => {
    const decisions: string[] = [];
    const approving = new BridgeServer({
      port: 0,
      token,
      roots: [root],
      execMode: 'approve',
      requestApproval: async (request) => {
        decisions.push(request.command);
        return true;
      },
    });
    await approving.start();
    try {
      const res = await fetch(`http://127.0.0.1:${approving.port}/api/exec`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: json({ command: 'echo approved-run' }),
      });
      const body = (await res.json()) as { ok: boolean; stdout: string };
      expect(res.status).toBe(200);
      expect(body.stdout).toContain('approved-run');
      expect(decisions).toHaveLength(1);
    } finally {
      await approving.stop();
    }
  });

  it('승인 모드에서 거부하면 403', async () => {
    const denying = new BridgeServer({
      port: 0,
      token,
      roots: [root],
      execMode: 'approve',
      requestApproval: async () => false,
    });
    await denying.start();
    try {
      const res = await fetch(`http://127.0.0.1:${denying.port}/api/exec`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: json({ command: 'echo nope' }),
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe('not_approved');
    } finally {
      await denying.stop();
    }
  });

  it('승인 요청은 respondApproval 로 결정할 수 있다', async () => {
    const pending: string[] = [];
    server.setExecMode('approve');
    const pendingServer = new BridgeServer({
      port: 0,
      token,
      roots: [root],
      execMode: 'approve',
      onApprovalRequest: (request) => pending.push(request.id),
    });
    await pendingServer.start();
    try {
      const promise = fetch(`http://127.0.0.1:${pendingServer.port}/api/exec`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: json({ command: 'echo decided' }),
      });
      await new Promise((r) => setTimeout(r, 100));
      expect(pending).toHaveLength(1);
      expect(pendingServer.respondApproval(pending[0] as string, true)).toBe(true);
      const res = await promise;
      expect(res.status).toBe(200);
    } finally {
      await pendingServer.stop();
    }
  });
});

describe('연결 정보', () => {
  it('피클에게 보낼 텍스트에 주소·토큰·폴더·엔드포인트가 들어간다', () => {
    const text = server.connectionInfoText();
    expect(text).toContain('PickleLink 연결 정보');
    expect(text).toContain(server.localUrl);
    expect(text).toContain(token);
    expect(text).toContain(fs.realpathSync(root));
    expect(text).toContain('/api/files/write');
  });
});
