import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * v0.2.4 — 실제 사용자 도메인이 예시·placeholder·주석·테스트에 남지 않았는지 확인합니다.
 *
 * 검사 문자열은 파일에 그대로 적지 않고 조각을 붙여 만듭니다.
 * (이 테스트 파일 자체가 검색에 걸리지 않게)
 */
const PERSONAL_DOMAINS = [['ok', 'good', '021', '1'].join(''), ['gu', 'stj'].join('')];

const SCAN_ROOTS = ['src', 'tests', 'scripts', '.github'];
const SCAN_FILES = ['README.md', 'package.json', 'electron-builder.yml', 'LICENSE'];
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.md', '.json', '.yml', '.yaml', '.html', '.css', '.mjs', '.txt']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'release', '.git']);

function collectFiles(root: string): string[] {
  const absolute = path.join(process.cwd(), root);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.statSync(absolute);
  if (stat.isFile()) return [absolute];
  const files: string[] = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      files.push(...collectFiles(path.join(root, entry.name)));
    } else if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(path.join(absolute, entry.name));
    }
  }
  return files;
}

describe('개인정보·실제 도메인 제거', () => {
  const files = [...SCAN_ROOTS.flatMap((root) => collectFiles(root)), ...SCAN_FILES.flatMap((file) => collectFiles(file))];

  it('검사할 파일을 찾았다', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('실제 도메인이 예시·주석·테스트에 한 곳도 남아 있지 않다', () => {
    const hits: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const domain of PERSONAL_DOMAINS) {
        if (text.toLowerCase().includes(domain.toLowerCase())) {
          hits.push(`${path.relative(process.cwd(), file)} → ${domain}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('고정 주소 예시는 중립적인 example.com 을 쓴다', () => {
    const tunnelUi = fs.readFileSync(path.join(process.cwd(), 'src/renderer/src/tunnel-ui.tsx'), 'utf8');
    expect(tunnelUi).toContain('placeholder="https://pc.example.com"');

    const tunnelModes = fs.readFileSync(path.join(process.cwd(), 'src/main/tunnel-modes.ts'), 'utf8');
    expect(tunnelModes).toContain('https://pc.example.com');

    const tests = fs.readFileSync(path.join(process.cwd(), 'tests/tunnel-modes.test.ts'), 'utf8');
    expect(tests).toContain('https://pc.example.com');
  });
});
