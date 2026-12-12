import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShellWorker, ShellWorkerPool, MARKER_PATTERN, scriptFor, shellSpec, stripMarker } from '../src/main/bridge/shell-worker';

const created: Array<{ dispose(): void }> = [];

function makeWorker(options: { idleMs?: number } = {}): ShellWorker {
  const worker = new ShellWorker(options);
  created.push(worker);
  return worker;
}

afterEach(() => {
  for (const item of created.splice(0)) item.dispose();
});

describe('상주 셸 워커', () => {
  it('셸 프로세스를 한 번만 띄우고 여러 명령을 처리한다', async () => {
    const worker = makeWorker();
    const first = await worker.run('echo one', { cwd: os.tmpdir() });
    const second = await worker.run('echo two', { cwd: os.tmpdir() });
    expect(first.stdout.trim()).toBe('one');
    expect(second.stdout.trim()).toBe('two');
    expect(first.runner).toBe('worker');
    expect(worker.spawns).toBe(1);
    expect(worker.completed).toBe(2);
  });

  it('명령마다 작업 폴더(cwd)를 적용한다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-worker-'));
    try {
      const worker = makeWorker();
      const result = await worker.run(process.platform === 'win32' ? 'cd' : 'pwd', { cwd: dir });
      expect(fs.realpathSync(result.stdout.trim())).toBe(fs.realpathSync(dir));
      expect(result.ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('종료 코드와 stderr 를 구분해 돌려준다', async () => {
    const worker = makeWorker();
    const fail = await worker.run(process.platform === 'win32' ? 'exit /b 3' : 'exit 3', { cwd: os.tmpdir() });
    expect(fail.ok).toBe(false);
    expect(fail.code).not.toBe(0);

    const second = await worker.run(
      process.platform === 'win32' ? 'echo out & echo err 1>&2' : 'echo out; echo err >&2',
      { cwd: os.tmpdir() },
    );
    expect(second.stdout).toContain('out');
    expect(second.stderr).toContain('err');
    // 셸이 죽었으니 다음 명령에서 새 세션을 띄워 자동 복구한다.
    expect(worker.spawns).toBeGreaterThanOrEqual(2);
  });

  it('출력이 한도를 넘으면 truncated 로 표시하고 잘라 낸다', async () => {
    const worker = makeWorker();
    const command = process.platform === 'win32' ? 'for /L %i in (1,1,5000) do @echo 0123456789' : 'for i in $(seq 1 5000); do echo 0123456789; done';
    const result = await worker.run(command, { cwd: os.tmpdir(), maxOutputBytes: 1024 });
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(1024);
    expect(result.ok).toBe(false);
  });

  it('타임아웃이면 timedOut 으로 끝나고 다음 명령은 새 세션에서 실행된다', async () => {
    const worker = makeWorker();
    const slow = await worker.run(process.platform === 'win32' ? 'ping -n 4 127.0.0.1 > nul' : 'sleep 4', {
      cwd: os.tmpdir(),
      timeoutMs: 1_000,
    });
    expect(slow.timedOut).toBe(true);
    expect(slow.ok).toBe(false);

    const after = await worker.run('echo recovered', { cwd: os.tmpdir() });
    expect(after.stdout.trim()).toBe('recovered');
    expect(worker.spawns).toBe(2);
  }, 20_000);

  it('풀은 워커를 나눠 쓰고 dispose 로 모두 정리한다', async () => {
    const pool = new ShellWorkerPool({ size: 2 });
    created.push(pool);
    const results = await Promise.all([
      pool.run('echo a', { cwd: os.tmpdir() }),
      pool.run('echo b', { cwd: os.tmpdir() }),
    ]);
    expect(results.map((r) => r.stdout.trim()).sort()).toEqual(['a', 'b']);
    expect(pool.sessions).toBe(2);
    pool.dispose();
    expect(pool.sessions).toBe(0);
  });

  it('dispose 이후에는 한 번짜리 실행으로 되돌아간다', async () => {
    const worker = new ShellWorker();
    worker.dispose();
    const result = await worker.run('echo fallback', { cwd: os.tmpdir() });
    expect(result.stdout).toContain('fallback');
    expect(result.runner).toBe('spawn');
  });
});

describe('셸 워커 프로토콜', () => {
  it('플랫폼별 셸과 준비 명령을 고른다', () => {
    const win = shellSpec('win32');
    expect(win.args).toEqual(['/Q', '/D']);
    expect(win.prelude.join(' ')).toContain('chcp 65001');
    const posix = shellSpec('linux');
    expect(posix.file).toMatch(/bash|sh$/);
    expect(posix.prelude.join(' ')).toContain('set +e');
  });

  it('명령 스크립트에 cwd·명령·종료코드 마커가 들어간다', () => {
    const win = scriptFor('win32', 'C:\\Users\\me\\Documents', 'dir', 'abc123');
    expect(win).toContain('cd /d "C:\\Users\\me\\Documents"');
    expect(win).toContain('dir');
    expect(win).toContain('echo __PL_END__abc123:%ERRORLEVEL%');

    const posix = scriptFor('linux', "/home/me/it's here", 'ls', 'abc123');
    expect(posix).toContain("cd -- '/home/me/it'\\''s here'");
    expect(posix).toContain('printf');
    expect(posix).toContain('__PL_END__abc123:%d');
  });

  it('출력 끝의 마커를 지우고, 마커 패턴은 난수와 종료코드를 잡는다', () => {
    expect(stripMarker('hello\n__PL_END__a1b2c3:0\n')).toBe('hello');
    expect(MARKER_PATTERN.exec('x\r\n__PL_END__a1b2c3:7\r\n')?.[2]).toBe('7');
    expect(MARKER_PATTERN.exec('no marker here')).toBeNull();
  });

  it('따옴표가 들어간 cwd 도 안전하게 인용한다', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-quote-'));
    const dir = path.join(base, "it's dir");
    fs.mkdirSync(dir);
    try {
      const worker = makeWorker();
      const result = await worker.run(process.platform === 'win32' ? 'cd' : 'pwd', { cwd: dir });
      expect(result.ok).toBe(true);
      expect(fs.realpathSync(result.stdout.trim())).toBe(fs.realpathSync(dir));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
