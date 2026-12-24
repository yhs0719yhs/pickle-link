/**
 * Tailscale 원클릭 설치·로그인에 쓰는 순수 함수 (v0.2.4).
 *
 * 메인 프로세스(설치·로그인 실행)와 렌더러(버튼·안내 표시)가 같은 규칙을 쓰도록
 * shared 에 둡니다. Electron·child_process 에 의존하지 않으므로 그대로 테스트할 수 있습니다.
 */

/** UI 가 보여줄 다음 단계: 설치 → 로그인 → 준비 완료 */
export type TailscaleSetupStage = 'install' | 'login' | 'ready';

/** Tailscale 이 설치되어 있는지·로그인되어 있는지로 다음 단계를 정합니다. */
export function tailscaleSetupStage(info: { installed?: boolean; loggedIn?: boolean } | null | undefined): TailscaleSetupStage {
  if (!info?.installed) return 'install';
  return info.loggedIn ? 'ready' : 'login';
}

/**
 * Windows 원클릭 설치 명령 (winget).
 * `--silent` 로 진행 창을 띄우지 않고, 약관·소스 동의를 미리 넘겨 사용자가 Y/N 을 누를 일을 없앱니다.
 * 설치 자체는 MSI 라서 관리자 권한(UAC) 확인 창이 한 번 뜹니다.
 */
export const TAILSCALE_INSTALL_ARGS: string[] = [
  'install',
  '--id',
  'Tailscale.Tailscale',
  '-e',
  '--silent',
  '--accept-package-agreements',
  '--accept-source-agreements',
];

/** 원클릭 설치를 지원하는 OS 에서만 명령을 돌려줍니다. */
export function tailscaleInstallCommand(platform: NodeJS.Platform | string): { file: string; args: string[] } | null {
  if (platform !== 'win32') return null;
  return { file: 'winget', args: [...TAILSCALE_INSTALL_ARGS] };
}

/** 로그인(브라우저 인증) 명령. 설치만 되어 있고 로그인 전이면 이걸 실행합니다. */
export const TAILSCALE_LOGIN_ARGS: string[] = ['up'];

/** 자동 설치가 안 될 때 안내할 공식 다운로드 페이지. */
export function tailscaleDownloadUrl(platform: NodeJS.Platform | string): string {
  if (platform === 'win32') return 'https://tailscale.com/download/windows';
  if (platform === 'darwin') return 'https://tailscale.com/download/mac';
  if (platform === 'linux') return 'https://tailscale.com/download/linux';
  return 'https://tailscale.com/download';
}

/** 설치 안내 한 줄 — OS 별 다운로드 페이지를 가리킵니다. */
export function tailscaleInstallHint(platform: NodeJS.Platform | string = process.platform): string {
  return `"Tailscale 설치" 버튼 (또는 ${tailscaleDownloadUrl(platform)})`;
}

/** 원클릭 설치(winget)를 지원하지 않는 OS 에서 보여줄 설치 방법 한 줄. */
export function tailscaleManualInstallHint(platform: NodeJS.Platform | string = process.platform): string {
  if (platform === 'darwin') {
    return 'macOS 에서는 Tailscale 공식 앱을 설치해 주세요. https://tailscale.com/download/mac 에서 .pkg/.zip 을 받거나 `brew install --cask tailscale` 을 실행하면 됩니다.';
  }
  return `원클릭 설치는 Windows에서만 지원합니다. ${tailscaleDownloadUrl(platform)} 에서 설치해 주세요.`;
}

/**
 * CLI 출력에서 로그인·Funnel 활성화 주소를 뽑습니다.
 *
 * - `tailscale up` → `To authenticate, visit: https://login.tailscale.com/a/xxxxxxxx`
 * - `tailscale funnel` → `Funnel is not enabled ... https://login.tailscale.com/f/funnel?node=...`
 *
 * 문장 끝의 마침표·괄호는 주소가 아니므로 잘라냅니다.
 */
const TAILSCALE_AUTH_URL_PATTERN = /https:\/\/(?:login|controlplane)\.tailscale\.com\/[^\s"'<>)\]]+/i;

export function extractTailscaleAuthUrl(text: string): string | undefined {
  const match = String(text ?? '').match(TAILSCALE_AUTH_URL_PATTERN);
  const raw = match?.[0];
  if (!raw) return undefined;
  const cleaned = raw.replace(/[.,;:!?'")\]}]+$/g, '');
  return cleaned.length > 'https://login.tailscale.com/'.length ? cleaned : undefined;
}

/** winget 출력에 섞여 나오는 진행률(`42%`)을 숫자로. 없거나 범위를 벗어나면 undefined. */
export function parseWingetProgress(line: string): number | undefined {
  const match = String(line ?? '').match(/(\d{1,3})\s*%/);
  const raw = match?.[1];
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}
