import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** 개발 모드에서는 Vite가 인라인 스크립트를 주입하므로 CSP meta를 잠시 걷어냅니다. */
function devCspPlugin() {
  return {
    name: 'picklelink-dev-csp',
    apply: 'serve' as const,
    transformIndexHtml(html: string) {
      return html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '');
    },
  };
}

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), devCspPlugin()],
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    target: 'chrome120',
  },
  server: {
    host: '127.0.0.1',
  },
  preview: {
    host: '127.0.0.1',
  },
});
