/**
 * 자동 업데이트 지원 여부 판단 (v0.2.7).
 *
 * Electron(app)에 의존하지 않는 순수 모듈이라 그대로 테스트할 수 있습니다.
 * 실제 electron-updater 초기화는 updater.ts 가 맡습니다.
 *
 * - 개발 빌드: 확인하지 않음
 * - Windows 포터블(.exe): 스스로 설치할 수 없어 수동
 * - macOS 미서명 빌드: Squirrel.Mac 은 코드 서명을 요구해서(서명이 없으면 업데이트를
 *   적용할 수 없음) 자동 업데이트 대신 Releases 에서 새 .dmg 를 받도록 안내합니다.
 */

export interface UpdateSupport {
  supported: boolean;
  note?: string;
}

export const MAC_MANUAL_UPDATE_NOTE =
  'macOS 미서명 빌드는 자동 업데이트를 지원하지 않습니다. GitHub Releases 에서 새 버전 .dmg 를 내려받아 Applications 폴더의 PickleLink.app 을 바꿔 주세요.';

export function updateSupport(input: {
  platform?: NodeJS.Platform;
  isPackaged: boolean;
  portable?: boolean;
}): UpdateSupport {
  const platform = input.platform ?? process.platform;
  if (!input.isPackaged) {
    return { supported: false, note: '개발 빌드에서는 자동 업데이트를 확인하지 않습니다.' };
  }
  if (platform === 'darwin') {
    return { supported: false, note: MAC_MANUAL_UPDATE_NOTE };
  }
  if (input.portable && platform === 'win32') {
    return {
      supported: false,
      note: '포터블 실행판은 스스로 업데이트할 수 없습니다. 설치판(.exe)을 쓰면 새 버전을 원클릭으로 받습니다.',
    };
  }
  return { supported: true };
}
