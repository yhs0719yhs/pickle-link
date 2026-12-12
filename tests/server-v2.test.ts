import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeServer, mimeForFile, type ActivityKind, type ScreenHooks } from '../src/main/bridge/server';
import { generateToken } from '../src/main/security/token';

let base: string;
let root: string;
let outside: string;
let server: BridgeServer;
let token: string;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0xff]);
const BINARY = Buffer.from([0, 1, 2, 3, 250, 251, 255, 0x0d, 0x0a, 0x00]);

function fakeScreen(scene: Buffer = PNG): ScreenHooks {
  return {
    async capture() {
      return { png: scene, width: 1280, height: 720, id: 'screen:0:0', name: '화면 1' };
    },
    async list() {
      return [
        { id: 'screen:0:0', name: '화면 1', kind: 'screen' as const, displayId: '2528732444' },
        { id: 'window:1:0', name: 'Blender 5.3', kind: 'window' as const },
      ];
    },
  };
}

async function startServer(overrides: Partial<ConstructorParameters<typeof BridgeServer>[0]> = {}): Promise<BridgeServer> {
  const instance = new BridgeServer({
    port: 0,
    token,
    roots: [root],
    execMode: 'off',
    deviceName: 'test-pc',
    version: '0.2.0-test',
    ...overrides,
  });
  await instance.start();
  return instance;
}

async function call(
  port: number,
  pathname: string,
  init: RequestInit = {},
  useToken: string | null = token,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (useToken) headers.set('authorization', `Bearer ${useToken}`);
  return fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, headers });
}

const q = (p: string) => encodeURIComponent(p);
const json = (value: unknown) => JSON.stringify(value);

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-v2-'));
  root = path.join(base, 'shared');
  outside = path.join(base, 'private');
  fs.mkdirSync(path.join(root, 'notes'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'hello.txt'), 'hello picklelink');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
  token = generateToken();
  server = await startServer();
});

afterEach(async () => {
  await server.stop();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('바이너리 전송 (read-raw / write-raw)', () => {
  it('read-raw 는 파일 원본 바이트를 스트림으로 준다', async () => {
    const target = path.join(root, 'binary.bin');
    fs.writeFileSync(target, BINARY);
    const res = await call(server.port, `/api/files/read-raw?path=${q(target)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-length')).toBe(String(BINARY.byteLength));
    expect(res.headers.get('x-picklelink-truncated')).toBe('0');
    const body = Buffer.from(await res.arrayBuffer());
    expect([...body]).toEqual([...BINARY]);
  });

  it('read-raw 는 확장자에 맞는 MIME 과 maxBytes 잘라내기를 지원한다', async () => {
    const target = path.join(root, 'hello.txt');
    const full = await call(server.port, `/api/files/read-raw?path=${q(target)}`);
    expect(full.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await full.text()).toBe('hello picklelink');

    const cut = await call(server.port, `/api/files/read-raw?path=${q(target)}&maxBytes=5`);
    expect(cut.status).toBe(200);
    expect(cut.headers.get('x-picklelink-truncated')).toBe('1');
    expect(await cut.text()).toBe('hello');
  });

  it('read-raw 도 허용 폴더 밖·민감 경로를 막는다', async () => {
    const outsideFile = path.join(outside, 'secret.txt');
    expect((await call(server.port, `/api/files/read-raw?path=${q(outsideFile)}`)).status).toBe(403);
    fs.mkdirSync(path.join(root, '.ssh'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ssh', 'id_rsa'), 'PRIVATE');
    expect((await call(server.port, `/api/files/read-raw?path=${q(path.join(root, '.ssh', 'id_rsa'))}`)).status).toBe(403);
    expect((await call(server.port, `/api/files/read-raw?path=${q(root)}`)).status).toBe(400);
  });

  it('write-raw 는 본문 바이트를 그대로 저장한다 (생성 201 → 덮어쓰기 200)', async () => {
    const target = path.join(root, 'upload', 'raw.bin');
    const created = await call(server.port, `/api/files/write-raw?path=${q(target)}`, { method: 'POST', body: BINARY });
    expect(created.status).toBe(201);
    expect([...fs.readFileSync(target)]).toEqual([...BINARY]);
    expect((await created.json()).bytes).toBe(BINARY.byteLength);

    const overwrite = await call(server.port, `/api/files/write-raw?path=${q(target)}`, {
      method: 'POST',
      body: Buffer.from('다시 씀'),
    });
    expect(overwrite.status).toBe(200);
    expect(fs.readFileSync(target, 'utf8')).toBe('다시 씀');
  });

  it('write-raw 는 허용 폴더 밖에 파일을 만들지 않는다', async () => {
    const target = path.join(outside, 'evil.bin');
    const res = await call(server.port, `/api/files/write-raw?path=${q(target)}`, { method: 'POST', body: BINARY });
    expect(res.status).toBe(403);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('write-raw 는 한도를 넘으면 413 으로 거부하고 임시 파일을 남기지 않는다', async () => {
    const small = await startServer({ maxRawWriteBytes: 32 });
    try {
      const target = path.join(root, 'big.bin');
      const res = await call(small.port, `/api/files/write-raw?path=${q(target)}`, {
        method: 'POST',
        body: Buffer.alloc(1024, 7),
      });
      expect(res.status).toBe(413);
      expect((await res.json()).error).toBe('too_large');
      expect(fs.existsSync(target)).toBe(false);
      const leftovers = fs.readdirSync(root).filter((name) => name.startsWith('.picklelink-tmp-'));
      expect(leftovers).toEqual([]);
    } finally {
      await small.stop();
    }
  });

  it('write-raw 는 createParents=0 이면 상위 폴더를 만들지 않는다', async () => {
    const target = path.join(root, 'missing', 'deep', 'x.bin');
    const res = await call(server.port, `/api/files/write-raw?path=${q(target)}&createParents=0`, {
      method: 'POST',
      body: BINARY,
    });
    expect(res.status).toBe(409);
  });

  it('MIME 표를 확장자별로 돌려준다', () => {
    expect(mimeForFile('/a/b/c.png')).toBe('image/png');
    expect(mimeForFile('movie.mp4')).toBe('video/mp4');
    expect(mimeForFile('unknown.zzz')).toBe('application/octet-stream');
  });
});

describe('화면 읽기 API', () => {
  it('기본값(꺼짐)에서는 403 screen_disabled', async () => {
    const res = await call(server.port, '/api/screen');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('screen_disabled');
    const windows = await call(server.port, '/api/screen/windows');
    expect(windows.status).toBe(403);
  });

  it('켜져 있으면 PNG 바이트와 크기 헤더를 준다', async () => {
    const withScreen = await startServer({ screenCaptureEnabled: true, screen: fakeScreen() });
    try {
      const res = await call(withScreen.port, '/api/screen');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('x-picklelink-width')).toBe('1280');
      expect(res.headers.get('x-picklelink-height')).toBe('720');
      const body = Buffer.from(await res.arrayBuffer());
      expect([...body]).toEqual([...PNG]);

      const asJson = await call(withScreen.port, '/api/screen?format=json');
      const payload = await asJson.json();
      expect(payload.ok).toBe(true);
      expect(payload.width).toBe(1280);
      expect(Buffer.from(payload.pngBase64, 'base64').length).toBe(PNG.byteLength);
    } finally {
      await withScreen.stop();
    }
  });

  it('창 목록을 화면/창으로 나눠 준다', async () => {
    const withScreen = await startServer({ screenCaptureEnabled: true, screen: fakeScreen() });
    try {
      const res = await call(withScreen.port, '/api/screen/windows');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.screens).toHaveLength(1);
      expect(body.windows[0].name).toBe('Blender 5.3');
    } finally {
      await withScreen.stop();
    }
  });

  it('화면 읽기를 켰지만 캡처 구현이 없는 환경은 503', async () => {
    const noHooks = await startServer({ screenCaptureEnabled: true });
    try {
      const res = await call(noHooks.port, '/api/screen');
      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe('screen_unavailable');
    } finally {
      await noHooks.stop();
    }
  });

  it('토글과 /api/info·연결 정보에 현재 화면 읽기 상태가 드러난다', async () => {
    const info = await call(server.port, '/api/info');
    const before = await info.json();
    expect(before.screenCaptureEnabled).toBe(false);
    expect(before.endpoints).toContain('/api/screen');
    expect(server.connectionInfoText()).toContain('화면 읽기: 꺼짐');

    server.setScreenCaptureEnabled(true);
    const after = await (await call(server.port, '/api/info')).json();
    expect(after.screenCaptureEnabled).toBe(true);
    expect(server.connectionInfoText()).toContain('화면 읽기: 허용');
  });
});

describe('속도·알림 연동', () => {
  it('exec 결과가 상주 셸 워커(runner=worker)로 표시된다', async () => {
    server.setExecMode('auto');
    const res = await call(server.port, '/api/exec', {
      method: 'POST',
      body: json({ command: process.platform === 'win32' ? 'echo fast-shell' : 'echo fast-shell' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stdout).toContain('fast-shell');
    expect(body.runner).toBe('worker');
    expect(server.persistentShell).toBe(true);
  });

  it('연속 실행에서도 셸 세션을 재사용한다', async () => {
    server.setExecMode('auto');
    for (let i = 0; i < 3; i += 1) {
      const res = await call(server.port, '/api/exec', { method: 'POST', body: json({ command: 'echo tick' }) });
      expect(res.status).toBe(200);
    }
    const info = await (await call(server.port, '/api/info')).json();
    expect(info.stats.total).toBeGreaterThanOrEqual(3);
  });

  it('persistentShell=false 면 기존 방식(spawn)으로 실행한다', async () => {
    const legacy = await startServer({ persistentShell: false });
    try {
      legacy.setExecMode('auto');
      const res = await call(legacy.port, '/api/exec', { method: 'POST', body: json({ command: 'echo legacy' }) });
      const body = await res.json();
      expect(body.runner).toBe('spawn');
      expect(legacy.persistentShell).toBe(false);
    } finally {
      await legacy.stop();
    }
  });

  it('피클의 작업 시작을 onActivity 로 알린다 (알림용)', async () => {
    const events: Array<{ kind: ActivityKind; detail: string }> = [];
    const noisy = await startServer({ onActivity: (activity) => events.push(activity) });
    try {
      await call(noisy.port, `/api/files/read?path=${q(path.join(root, 'hello.txt'))}`);
      await call(noisy.port, `/api/files/list?path=${q(root)}`);
      noisy.setExecMode('auto');
      await call(noisy.port, '/api/exec', { method: 'POST', body: json({ command: 'echo hi' }) });
      expect(events.map((e) => e.kind)).toEqual(['files', 'files', 'exec']);
      expect(events[2]?.detail).toContain('echo hi');
    } finally {
      await noisy.stop();
    }
  });

  it('인증 실패·거부 요청은 통계에 쌓인다', async () => {
    await call(server.port, '/api/info', {}, null);
    await call(server.port, `/api/files/read?path=${q(path.join(outside, 'secret.txt'))}`);
    expect(server.stats.denied).toBeGreaterThanOrEqual(2);
    expect(server.stats.total).toBeGreaterThanOrEqual(2);
  });

  it('/health 는 업타임을, /api/help 는 새 엔드포인트를 알려준다', async () => {
    const health = await (await call(server.port, '/health', {}, null)).json();
    expect(health.version).toBe('0.2.0-test');
    expect(health.uptimeSeconds).toBeGreaterThanOrEqual(0);

    const help = await (await call(server.port, '/api/help')).json();
    const paths = help.endpoints.map((e: { path: string }) => e.path);
    expect(paths.some((p: string) => p.startsWith('/api/files/read-raw'))).toBe(true);
    expect(paths.some((p: string) => p.startsWith('/api/files/write-raw'))).toBe(true);
    expect(paths.some((p: string) => p.startsWith('/api/screen'))).toBe(true);
  });
});

describe('설정 저장 (v0.2.0 필드)', () => {
  it('화면 읽기·온보딩·자동 실행 값을 저장하고 복원한다', async () => {
    const { readConfig, writeConfig, defaultConfig } = await import('../src/main/config');
    const dir = path.join(base, 'cfg');
    const cfg = {
      ...defaultConfig(base),
      screenCaptureEnabled: true,
      onboardingCompleted: true,
      autoLaunched: true,
    };
    writeConfig(dir, cfg);
    const loaded = readConfig(dir, base);
    expect(loaded.screenCaptureEnabled).toBe(true);
    expect(loaded.onboardingCompleted).toBe(true);
    expect(loaded.autoLaunched).toBe(true);
  });

  it('예전 설정 파일(필드 없음)은 안전한 기본값으로 읽는다', async () => {
    const { readConfig } = await import('../src/main/config');
    const dir = path.join(base, 'cfg-old');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), json({ version: 1, execMode: 'approve', roots: [root] }));
    const loaded = readConfig(dir, base);
    expect(loaded.screenCaptureEnabled).toBe(false);
    expect(loaded.onboardingCompleted).toBe(false);
    expect(loaded.execMode).toBe('approve');
  });
});

describe('터널 프로토콜', () => {
  it('QUIC 을 먼저 시도하는 인자를 만들고 폴백도 준비한다', async () => {
    const { tunnelArgs } = await import('../src/main/cloudflared');
    const quic = tunnelArgs('http://127.0.0.1:4587', 'quic');
    expect(quic).toContain('--protocol');
    expect(quic[quic.indexOf('--protocol') + 1]).toBe('quic');
    const auto = tunnelArgs('http://127.0.0.1:4587');
    expect(auto).not.toContain('--protocol');
  });
});
