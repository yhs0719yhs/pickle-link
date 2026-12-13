import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeServer } from '../src/main/bridge/server';
import { generateToken } from '../src/main/security/token';
import type { InputHooks, KeyboardRequest, MouseRequest } from '../src/main/input/types';

const PRIMARY = { id: '1', label: '기본 모니터', x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1, primary: true };

interface FakeInput extends InputHooks {
  mouses: MouseRequest[];
  keyboards: KeyboardRequest[];
}

function fakeInput(available = true): FakeInput {
  const mouses: MouseRequest[] = [];
  const keyboards: KeyboardRequest[] = [];
  return {
    available,
    mouses,
    keyboards,
    async displays() {
      return [PRIMARY];
    },
    async mouse(request: MouseRequest) {
      mouses.push(request);
      return { ok: true as const, action: request.action, x: 100, y: 200, display: '1' };
    },
    async keyboard(request: KeyboardRequest) {
      keyboards.push(request);
      return { ok: true as const, action: request.action, detail: 'ok' };
    },
    dispose() {
      /* noop */
    },
  };
}

let base: string;
let root: string;
let token: string;
let server: BridgeServer | null = null;

async function start(overrides: Record<string, unknown> = {}): Promise<BridgeServer> {
  const instance = new BridgeServer({
    port: 0,
    token,
    roots: [root],
    execMode: 'off',
    deviceName: 'test-pc',
    version: '0.2.2-test',
    ...overrides,
  });
  await instance.start();
  return instance;
}

async function post(pathname: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${server?.port}${pathname}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* ignore */
  }
  return { status: res.status, body: parsed };
}

async function get(pathname: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${server?.port}${pathname}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* ignore */
  }
  return { status: res.status, body: parsed };
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-input-'));
  root = path.join(base, 'shared');
  fs.mkdirSync(root, { recursive: true });
  token = generateToken();
});

afterEach(async () => {
  if (server) await server.stop();
  server = null;
  fs.rmSync(base, { recursive: true, force: true });
});

describe('화면 조작 API — 권한', () => {
  it('토글이 꺼져 있으면 403 input_disabled', async () => {
    server = await start({ inputControlEnabled: false, input: fakeInput() });
    const res = await post('/api/input/mouse', { action: 'click', x: 10, y: 10 });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('input_disabled');
    expect(res.body.message).toContain('화면 조작');
  });

  it('켜져 있어도 이 환경에 구현이 없으면 503 input_unavailable', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput(false) });
    const res = await post('/api/input/keyboard', { action: 'press', keys: 'enter' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('input_unavailable');
  });

  it('토큰이 없으면 401 (다른 API 와 동일)', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput() });
    const res = await fetch(`http://127.0.0.1:${server.port}/api/input/mouse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'click', x: 1, y: 1 }),
    });
    expect(res.status).toBe(401);
  });
});

describe('화면 조작 API — 마우스', () => {
  it('클릭 요청을 그대로 전달하고 좌표를 돌려준다', async () => {
    const input = fakeInput();
    server = await start({ inputControlEnabled: true, input });
    const res = await post('/api/input/mouse', {
      action: 'click',
      x: 640,
      y: 360,
      imageWidth: 1280,
      imageHeight: 720,
      button: 'right',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, action: 'click', x: 100, y: 200 });
    expect(input.mouses[0]).toMatchObject({ action: 'click', x: 640, y: 360, button: 'right', imageWidth: 1280 });
    const logged = server.stats.total;
    expect(logged).toBeGreaterThan(0);
  });

  it('드래그·스크롤도 허용 목록에 포함된다', async () => {
    const input = fakeInput();
    server = await start({ inputControlEnabled: true, input });
    for (const body of [
      { action: 'drag', from: { x: 1, y: 2 }, to: { x: 30, y: 40 } },
      { action: 'scroll', amount: -2 },
      { action: 'doubleClick', x: 5, y: 6 },
      { action: 'down', x: 1, y: 1 },
      { action: 'up', x: 1, y: 1 },
      { action: 'move', x: 7, y: 8 },
    ]) {
      const res = await post('/api/input/mouse', body);
      expect(res.status).toBe(200);
    }
    expect(input.mouses).toHaveLength(6);
  });

  it('알 수 없는 동작·잘못된 JSON 은 400', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput() });
    const unknown = await post('/api/input/mouse', { action: 'teleport', x: 1, y: 1 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('bad_request');
    expect(unknown.body.message).toContain('move|click');

    const broken = await post('/api/input/mouse', '{not json');
    expect(broken.status).toBe(400);

    const empty = await post('/api/input/mouse', {});
    expect(empty.status).toBe(400);
  });
});

describe('화면 조작 API — 키보드', () => {
  it('텍스트 입력 내용은 로그 요약에 남기지 않는다', async () => {
    const input = fakeInput();
    const entries: Array<{ path: string; summary: string }> = [];
    server = await start({
      inputControlEnabled: true,
      input,
      onLog: (entry: { path: string; summary: string }) => entries.push({ path: entry.path, summary: entry.summary }),
    });
    const res = await post('/api/input/keyboard', { action: 'type', text: '비밀번호123' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, action: 'type' });
    const inputEntry = entries.find((entry) => entry.path.includes('/api/input/keyboard'));
    expect(inputEntry?.summary).toContain('type');
    expect(inputEntry?.summary).toContain('7자');
    expect(JSON.stringify(entries)).not.toContain('비밀번호');
  });

  it('단축키 요청도 전달한다', async () => {
    const input = fakeInput();
    server = await start({ inputControlEnabled: true, input });
    const res = await post('/api/input/keyboard', { action: 'hotkey', keys: 'ctrl+s' });
    expect(res.status).toBe(200);
    expect(input.keyboards[0]).toEqual({ action: 'hotkey', keys: 'ctrl+s' });
  });

  it('없는 동작은 400', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput() });
    const res = await post('/api/input/keyboard', { action: 'dance' });
    expect(res.status).toBe(400);
  });
});

describe('화면 조작 — 안내 정보', () => {
  it('모니터 목록을 돌려준다', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput() });
    const res = await get('/api/input/displays');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.displays[0]).toMatchObject({ id: '1', primary: true, scaleFactor: 1 });
  });

  it('/api/info 와 /api/help 에 화면 조작 사용법이 드러난다', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput() });
    const info = await get('/api/info');
    expect(info.body.screenControlEnabled).toBe(true);
    expect(info.body.screenControlAvailable).toBe(true);
    expect(info.body.endpoints).toContain('/api/input/mouse');

    const help = await get('/api/help');
    const paths = (help.body.endpoints as Array<{ path: string }>).map((item) => item.path);
    expect(paths).toContain('/api/input/keyboard');
  });

  it('연결 정보 복사 텍스트에 화면 조작 상태와 예시가 들어간다', async () => {
    const input = fakeInput();
    server = await start({ inputControlEnabled: true, input });
    const text = server.connectionInfoText();
    expect(text).toContain('화면 조작: 허용');
    expect(text).toContain('POST /api/input/mouse');
    expect(text).toContain('"action":"click"');
  });

  it('꺼져 있으면 복사 텍스트에 예시를 넣지 않는다', async () => {
    server = await start({ inputControlEnabled: false, input: fakeInput() });
    const text = server.connectionInfoText();
    expect(text).toContain('화면 조작: 꺼짐');
    expect(text).not.toContain('"action":"click"');
  });

  it('토글을 끄면 즉시 403 으로 바뀐다', async () => {
    server = await start({ inputControlEnabled: true, input: fakeInput() });
    expect((await post('/api/input/keyboard', { action: 'press', keys: 'enter' })).status).toBe(200);
    server.setInputControlEnabled(false);
    expect((await post('/api/input/keyboard', { action: 'press', keys: 'enter' })).status).toBe(403);
  });
});

describe('기존 기능 회귀', () => {
  it('/api/info 는 화면 조작 정보가 추가돼도 기존 필드를 유지한다', async () => {
    server = await start({ inputControlEnabled: false, input: fakeInput() });
    const res = await get('/api/info');
    expect(res.body).toMatchObject({ ok: true, app: 'PickleLink', deviceName: 'test-pc' });
    expect(res.body.allowedRoots).toHaveLength(1);
  });

  it('dispose 는 주입한 입력 훅을 정리한다', async () => {
    const input = fakeInput();
    const spy = vi.spyOn(input, 'dispose');
    server = await start({ inputControlEnabled: true, input });
    server.dispose();
    expect(spy).toHaveBeenCalled();
  });
});
