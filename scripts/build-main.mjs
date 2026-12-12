import { build } from 'esbuild';
import { rmSync } from 'node:fs';

rmSync('dist/main', { recursive: true, force: true });
rmSync('dist/preload', { recursive: true, force: true });

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: false,
  minify: false,
  logLevel: 'info',
  // electron-updater 는 패키징된 앱의 node_modules 에서 런타임에 불러옵니다(번들 제외).
  external: ['electron', 'electron-updater'],
};

await build({ ...shared, entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.js' });
await build({ ...shared, entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload/index.js' });
await build({ ...shared, entryPoints: ['src/preload/overlay.ts'], outfile: 'dist/preload/overlay.js' });

console.log('[build:main] main + preload(index, overlay) built');
