/**
 * 실행 인자 해석.
 *
 * v0.2.1까지는 `process.argv.includes('--hidden')` 하나로 창을 숨겼습니다. 그런데
 * 설치 직후(electron-builder NSIS runAfterFinish)와 사용자가 아이콘을 눌렀을 때까지
 * "혹시 --hidden 이 섞여 있지 않나"를 구분하지 못했고, 설치/업데이트 후 창이 뜨지
 * 않는다는 보고가 있었습니다. 여기서는 규칙을 못 박습니다.
 *
 *  - `--hidden` / `--autostart` / `--startup`  → 로그인 자동 시작에서만 붙는 인자
 *  - `--show` / `--visible`                    → 어떤 경우에도 창을 띄움 (설치 관리자·업데이트 후)
 *  - 그 밖(인자 없음, 아이콘 실행)             → 항상 창을 띄움
 *  - 온보딩을 아직 끝내지 않았으면             → 인자와 무관하게 창을 띄움 (첫 설정 화면)
 */
const HIDDEN_FLAGS = ['--hidden', '--autostart', '--startup'];
const VISIBLE_FLAGS = ['--show', '--visible'];

function hasFlag(argv: readonly string[], flags: readonly string[]): boolean {
  return argv.some((arg) => {
    const lower = arg.toLowerCase();
    return flags.some((flag) => lower === flag || lower.startsWith(`${flag}=`));
  });
}

/** 로그인 자동 시작으로 조용히 뜬 실행인지 */
export function launchedFromAutostart(argv: readonly string[]): boolean {
  return hasFlag(argv, HIDDEN_FLAGS);
}

/** 창을 반드시 띄우라는 명시적 요청인지 */
export function wantsVisibleWindow(argv: readonly string[]): boolean {
  return hasFlag(argv, VISIBLE_FLAGS);
}

/** 트레이에서만 조용히 시작해야 하는 실행인지 (아니면 무조건 창을 띄운다) */
export function shouldStartHidden(argv: readonly string[], onboardingCompleted: boolean): boolean {
  if (wantsVisibleWindow(argv)) return false;
  if (!launchedFromAutostart(argv)) return false;
  // 첫 실행(설정/온보딩 전)에는 절대 숨기지 않는다 — 사용자가 설정 화면을 못 보게 된다.
  return onboardingCompleted === true;
}

/** 자동 시작 등록에 쓰는 인자 (실행 시 창을 숨기기 위한 표식) */
export const AUTOSTART_FLAG = '--hidden';
