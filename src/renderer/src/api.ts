import type { PickleLinkApi } from '../../preload/index';
import type { AppState, ApprovalRequest, RequestLogEntry, UpdateState } from '../../shared/types';

export type RunAction = (key: string, fn: () => Promise<unknown>, success?: string) => Promise<void>;

function createMockState(): AppState {
  return {
    deviceName: 'DESKTOP-DEMO',
    version: '0.2.5',
    platform: 'win32',
    server: {
      running: true,
      port: 4587,
      localUrl: 'http://127.0.0.1:4587',
      token: 'pk_mock_token_for_preview_only_1234567890',
      tokenCreatedAt: Date.now() - 540_000,
      startedAt: Date.now() - 540_000,
      uptimeSeconds: 540,
      persistentShell: true,
    },
    tunnel: {
      status: 'running',
      url: 'https://pickle-link-demo.trycloudflare.com',
      cloudflared: { found: true, path: 'C:\\Users\\me\\AppData\\Roaming\\PickleLink\\cloudflared\\cloudflared.exe' },
      downloading: false,
      protocol: 'quic',
      mode: 'quick',
      http2: false,
      tokenSaved: false,
      tailscale: { installed: false, loggedIn: false },
    },
    roots: [
      { id: 'r_1', path: 'C:\\Users\\me\\Documents', label: 'Documents' },
      { id: 'r_2', path: 'C:\\Users\\me\\Desktop', label: 'Desktop' },
    ],
    execMode: 'approve',
    logs: [
      {
        id: '1',
        time: Date.now() - 8_000,
        method: 'POST',
        path: '/api/exec',
        status: 200,
        ok: true,
        ms: 21,
        summary: '명령 실행: git status',
      },
      {
        id: '2',
        time: Date.now() - 41_000,
        method: 'GET',
        path: '/api/files/list?path=C%3A%5CUsers%5Cme%5CDesktop',
        status: 200,
        ok: true,
        ms: 12,
        summary: '폴더 목록: C:\\Users\\me\\Desktop',
      },
      {
        id: '3',
        time: Date.now() - 96_000,
        method: 'GET',
        path: '/api/files/read-raw?path=..%2F..%2F.ssh%2Fid_rsa',
        status: 403,
        ok: false,
        ms: 3,
        summary: '',
      },
    ],
    pendingApprovals: [],
    dataDir: 'C:\\Users\\me\\AppData\\Roaming\\PickleLink',
    stats: { total: 3, denied: 1, lastMs: 21, avgMs: 12 },
    screenCapture: { enabled: false, available: true },
    screenControl: {
      enabled: false,
      available: true,
      endpoints: ['POST /api/input/mouse', 'POST /api/input/keyboard', 'GET /api/input/displays'],
      note: '커서 이동·클릭·드래그·스크롤과 글자 입력·단축키를 허용합니다. 입력한 내용은 로그에 남기지 않습니다.',
    },
    onboardingCompleted: false,
    autoStartTunnel: false,
    autoLaunch: false,
    autoLaunchDetail: '등록되지 않음',
    update: { status: 'idle', currentVersion: '0.2.5' },
  };
}

/** 브라우저 미리보기(Vite 단독 실행)에서 쓰는 목업. 실제 앱에서는 preload 브리지가 주입됩니다. */
function createMockApi(): PickleLinkApi {
  const state = createMockState();
  const noop = () => () => undefined;
  return {
    getState: async () => state,
    addRoots: async () => state,
    removeRoot: async () => state,
    setExecMode: async (mode) => ({ ...state, execMode: mode }),
    setDeviceName: async (name) => ({ ...state, deviceName: name }),
    startTunnel: async () => ({ ok: true, message: 'mock' }),
    stopTunnel: async () => state,
    configureTunnel: async (request) => ({
      ok: true,
      message: `터널 설정을 저장했습니다. (${request.mode ?? state.tunnel.mode ?? 'quick'})`,
    }),
    setAutoStartTunnel: async (enabled) => ({
      ok: true,
      enabled,
      message: enabled ? '앱을 실행하면 터널도 자동으로 엽니다.' : '앱 실행 시 터널 자동 시작을 껐습니다.',
    }),
    checkTailscale: async () => ({
      installed: false,
      loggedIn: false,
      checkedAt: Date.now(),
      error: '미리보기에서는 Tailscale 상태를 확인할 수 없습니다.',
    }),
    installTailscale: async () => ({
      ok: false,
      manual: true,
      downloadUrl: 'https://tailscale.com/download/windows',
      message: '미리보기에서는 Tailscale을 설치할 수 없습니다.',
    }),
    loginTailscale: async () => ({ ok: false, message: '미리보기에서는 Tailscale 로그인을 실행할 수 없습니다.' }),
    installCloudflared: async () => ({ ok: true, message: 'mock' }),
    rotateToken: async () => state,
    killSwitch: async () => state,
    connectionInfo: async () => 'mock',
    copyText: async () => true,
    openExternal: async () => true,
    respondApproval: async () => true,
    setScreenCapture: async (enabled) => ({ ...state, screenCapture: { ...state.screenCapture, enabled } }),
    setScreenControl: async (enabled) => ({ ...state, screenControl: { ...state.screenControl, enabled } }),
    previewScreen: async () => ({ ok: false, width: 0, height: 0, error: '미리보기는 앱에서만 동작합니다.' }),
    setAutoLaunch: async (enabled) => ({ ok: true, enabled, message: enabled ? '자동 실행을 켰습니다.' : '자동 실행을 껐습니다.' }),
    completeOnboarding: async () => ({ ...state, onboardingCompleted: true }),
    restartOnboarding: async () => ({ ...state, onboardingCompleted: false }),
    checkUpdate: async (): Promise<UpdateState> => ({ status: 'not-available', currentVersion: '0.2.1', checkedAt: Date.now() }),
    downloadUpdate: async (): Promise<UpdateState> => ({ status: 'downloaded', currentVersion: '0.2.1', version: '0.2.2' }),
    installUpdate: async () => true,
    quit: async () => true,
    onStateUpdate: noop,
    onLog: (_cb: (entry: RequestLogEntry) => void) => noop(),
    onApproval: (_cb: (request: ApprovalRequest) => void) => noop(),
    onUpdate: (_cb: (state: UpdateState) => void) => noop(),
  };
}

export const api: PickleLinkApi = window.picklelink ?? createMockApi();

export const EXEC_OPTIONS: Array<{ mode: 'off' | 'approve' | 'auto'; title: string; desc: string; tone: string }> = [
  { mode: 'off', title: '꺼짐', desc: '파일 읽기·쓰기만 허용합니다. 가장 안전합니다.', tone: 'text-mint-300' },
  { mode: 'approve', title: '매번 승인', desc: '명령이 올 때마다 이 창에서 직접 승인해야 실행됩니다.', tone: 'text-amber-200' },
  { mode: 'auto', title: '자동 실행', desc: '허용 폴더 안에서 승인 없이 바로 실행합니다. 주의해서 쓰세요.', tone: 'text-rose-200' },
];

export const REPO_RELEASES_URL = 'https://github.com/yhs0719yhs/pickle-link/releases';

export const TUNNEL_MODE_OPTIONS: Array<{
  mode: NonNullable<AppState['tunnel']['mode']>;
  title: string;
  desc: string;
  tone: string;
}> = [
  {
    mode: 'quick',
    title: '빠른 임시 터널',
    desc: '설정 없이 바로 켜집니다. 주소가 매번 바뀝니다.',
    tone: 'text-mint-300',
  },
  {
    mode: 'cloudflare-named',
    title: 'Cloudflare 고정',
    desc: '터널 토큰과 보유 도메인으로 항상 같은 주소를 씁니다.',
    tone: 'text-sky-200',
  },
  {
    mode: 'tailscale-funnel',
    title: 'Tailscale Funnel',
    desc: 'PC의 Tailscale tailnet 주소로 443 HTTPS를 엽니다.',
    tone: 'text-amber-200',
  },
];

export function tunnelModeTitle(mode: AppState['tunnel']['mode']): string {
  return TUNNEL_MODE_OPTIONS.find((option) => option.mode === mode)?.title ?? '빠른 임시 터널';
}

/** 피클 채팅에 그대로 붙여넣는 연결 정보 프롬프트. */
export function connectionPrompt(state: AppState): string {
  const base = state.tunnel.status === 'running' && state.tunnel.url ? state.tunnel.url : state.server.localUrl;
  const execLabel = EXEC_OPTIONS.find((o) => o.mode === state.execMode)?.title ?? state.execMode;
  const screenLabel = state.screenCapture.enabled ? '허용 (/api/screen)' : '꺼짐';
  const controlLabel = state.screenControl.enabled ? '허용 (/api/input/mouse, /api/input/keyboard)' : '꺼짐';
  const roots = state.roots.map((r, i) => `  ${i + 1}. ${r.path}`).join('\n') || '  (없음)';
  return [
    'PickleLink 연결 정보',
    `기기: ${state.deviceName}`,
    `터널 방식: ${tunnelModeTitle(state.tunnel.mode)}`,
    `주소(HTTPS): ${base}`,
    `토큰: ${state.server.token || '(차단됨 — 앱에서 재발급 필요)'}`,
    `허용 폴더:\n${roots}`,
    `명령 실행: ${execLabel}`,
    `화면 읽기: ${screenLabel}`,
    `화면 조작: ${controlLabel}`,
    '',
    '사용법 (Bearer 인증):',
    `  curl -H "Authorization: Bearer <토큰>" ${base}/api/info`,
    '  GET  /health · /api/info · /api/files/list·read·read-raw·search',
    '  POST /api/files/write · /api/files/write-raw · /api/exec',
    '  GET  /api/screen · /api/screen/windows',
    '  POST /api/input/mouse          마우스 {action, x, y, imageWidth?, imageHeight?, button?}',
    '        action: move · click · doubleClick · down · up · drag · scroll',
    '  POST /api/input/keyboard       키보드 {action, text? | keys?} — type · press · hotkey (예: ctrl+s)',
    '',
    '화면 조작은 /api/screen 으로 받은 PNG 의 (x, y) 픽셀을 그대로 보내면 됩니다.',
  ].join('\n');
}
