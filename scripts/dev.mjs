// 개발 모드: Vite 개발 서버(렌더러) + Electron(메인)을 함께 띄웁니다.
import { spawn } from 'node:child_process';
import { build } from 'esbuild';

const VITE_PORT = 5173;
const children = [];

function run(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    shell: process.platform === 'win32',
  });
  children.push(child);
  child.on('exit', () => shutdown(child.exitCode ?? 0));
  return child;
}

function shutdown(code = 0) {
  for (const child of children) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'electron-updater'],
  logLevel: 'info',
};

await build({ ...shared, entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.js' });
await build({ ...shared, entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload/index.js' });
await build({ ...shared, entryPoints: ['src/preload/overlay.ts'], outfile: 'dist/preload/overlay.js' });

const vite = run('npx', ['vite', '--port', String(VITE_PORT), '--strictPort']);
void vite;

async function waitForVite() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${VITE_PORT}/`);
      if (res.ok) return true;
    } catch {
      /* not ready */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const ready = await waitForVite();
if (!ready) {
  console.error('[dev] Vite 개발 서버가 뜨지 않았습니다.');
  shutdown(1);
}

run('npx', ['electron', '.'], { VITE_DEV_SERVER_URL: `http://127.0.0.1:${VITE_PORT}` });
