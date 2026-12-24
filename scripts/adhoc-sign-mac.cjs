'use strict';

/**
 * macOS 미서명(ad-hoc) 빌드용 afterPack 훅 (v0.2.7).
 *
 * electron-builder 에서 `identity: null` 로 Developer ID 서명을 건너뛰면 .app 이 완전히
 * 서명되지 않은 상태로 남습니다. Apple Silicon(arm64) 은 서명이 없는 코드를 실행하지
 * 않아 "손상되었습니다" 로 막히기 때문에, 패키징 직후 애플 기본 도구인 codesign 으로
 * **ad-hoc 서명**(`--sign -`)만 해 둡니다.
 *
 * - Developer ID 서명·공증(notarization)이 아니므로 Gatekeeper 경고는 그대로 뜹니다.
 *   README 의 `xattr -cr /Applications/PickleLink.app` 안내를 따른 뒤 실행하면 됩니다.
 * - Windows/Linux 빌드에서는 아무 것도 하지 않습니다.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/** @param {import('electron-builder').AfterPackContext} context */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const productName = context.packager?.appInfo?.productFilename ?? 'PickleLink';
  const appPath = path.join(context.appOutDir, `${productName}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`[adhoc-sign-mac] .app 번들을 찾지 못했습니다: ${appPath}`);
  }

  console.log(`[adhoc-sign-mac] ad-hoc 서명 중: ${appPath}`);
  // 확장 속성(격리·Finder 정보 등)이 남아 있으면 codesign 이 거부하므로 먼저 지웁니다.
  try {
    execFileSync('xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch {
    /* 확장 속성이 없거나 xattr 이 없으면 그냥 진행 */
  }
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appPath], {
    stdio: 'inherit',
  });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit',
  });
  console.log('[adhoc-sign-mac] ad-hoc 서명 완료 (Developer ID 아님 · 공증 없음)');
};
