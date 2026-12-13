export type ExecMode = 'off' | 'approve' | 'auto';

export type TunnelStatus = 'stopped' | 'starting' | 'running' | 'error';

/**
 * 터널 방식
 * - quick: cloudflared Quick Tunnel (주소가 매번 바뀜)
 * - cloudflare-named: 보유 도메인의 Cloudflare Named Tunnel (터널 토큰 + 고정 주소)
 * - tailscale-funnel: Tailscale Funnel (tailnet DNSName 으로 443 HTTPS)
 */
export type TunnelMode = 'quick' | 'cloudflare-named' | 'tailscale-funnel';

/** PC 에 설치된 Tailscale CLI 상태 (터널 시작 전 확인용) */
export interface TailscaleState {
  installed: boolean;
  path?: string;
  version?: string;
  /** tailscale status --json 의 BackendState */
  backendState?: string;
  loggedIn: boolean;
  /** 예: pc.tailnet-xxxx.ts.net (끝 점 없이) */
  dnsName?: string;
  /** https://<dnsName> */
  publicUrl?: string;
  error?: string;
  checkedAt?: number;
  /** 지금 상태를 읽는 중인지 (앱을 켠 직후 "로그인 안 됨"으로 잘못 보이지 않게) */
  checking?: boolean;
  /** 지금 실행 중인 원클릭 작업 (없으면 대기) */
  busy?: 'install' | 'login';
  /** 마지막 진행 줄 (winget·tailscale 출력) */
  detail?: string;
  /** 설치 진행률 0~100 (알 수 있을 때만) */
  progress?: number;
  /** 로그인 또는 Funnel 활성화 주소 — 브라우저로 열 수 있습니다 */
  authUrl?: string;
  authKind?: 'login' | 'funnel';
}

/** Tailscale 원클릭 설치·로그인 실행 결과 (IPC) */
export interface TailscaleSetupResult {
  ok: boolean;
  message: string;
  /** 자동 설치가 안 될 때 안내할 공식 다운로드 페이지 */
  downloadUrl?: string;
  /** 직접 설치해야 하는 경우(다른 OS·winget 없음) */
  manual?: boolean;
  authUrl?: string;
}

export type UpdateStatus =
  | 'idle'
  | 'unsupported'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  /** 새로 내려받을 수 있는 버전 (status === 'available' | 'downloading' | 'downloaded') */
  version?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  error?: string;
  checkedAt?: number;
  /** 이 빌드에서 자동 업데이트를 쓸 수 없는 이유 (개발 빌드·포터블 실행 등) */
  note?: string;
}

export interface AllowedRoot {
  id: string;
  path: string;
  label?: string;
}

export interface RequestLogEntry {
  id: string;
  time: number;
  method: string;
  path: string;
  status: number;
  ok: boolean;
  ms: number;
  summary: string;
}

export interface CloudflaredState {
  found: boolean;
  path?: string;
  version?: string;
  source?: string;
}

export interface ServerState {
  running: boolean;
  port: number;
  localUrl: string;
  token: string;
  tokenCreatedAt: number;
  startedAt: number;
  uptimeSeconds: number;
  /** 상주 셸 워커가 명령을 처리 중인지 (체감 속도 개선 상태 표시용) */
  persistentShell: boolean;
}

export interface ServerStats {
  total: number;
  denied: number;
  lastMs: number;
  avgMs: number;
}

export interface TunnelState {
  status: TunnelStatus;
  url: string;
  error?: string;
  progress?: number;
  cloudflared: CloudflaredState;
  downloading: boolean;
  /** quic 로 붙었는지 (프로토콜 최적화 결과) */
  protocol?: string;
  /** 현재 선택된 터널 방식 */
  mode?: TunnelMode;
  /** 고정 터널에서 저장해 둔 공개 주소 (Cloudflare 고정 도메인 또는 Tailscale DNSName) */
  fixedUrl?: string;
  /** Cloudflare 터널 토큰이 저장되어 있는지 (토큰 원문은 렌더러로 보내지 않음) */
  tokenSaved?: boolean;
  /** 저장된 토큰의 마스킹 표시 (앞 4·뒤 4글자만) */
  tokenMasked?: string;
  /** Named Tunnel 에서 --protocol http2 를 강제할지 */
  http2?: boolean;
  /** Tailscale CLI 상태 */
  tailscale?: TailscaleState;
  /** 자동 시작이 준비물 부족으로 건너뛴 이유 등, 오류가 아닌 안내 */
  notice?: string;
}

/** 터널 설정 변경 요청 (IPC) */
export interface TunnelConfigureRequest {
  mode?: TunnelMode;
  /** Cloudflare Named Tunnel 의 고정 주소 (https://...) */
  publicUrl?: string;
  /** 새 Cloudflare 터널 토큰 (비우면 기존 값 유지) */
  token?: string;
  /** 저장된 토큰 삭제 */
  clearToken?: boolean;
  /** Named Tunnel 에서 HTTP/2 강제 */
  http2?: boolean;
}

export interface ScreenCaptureState {
  enabled: boolean;
  /** 이 실행 환경에서 캡처가 실제로 가능한지 (desktopCapturer 연결 여부) */
  available: boolean;
  note?: string;
}

/** 원격 마우스·키보드 조작 상태 */
export interface ScreenControlState {
  enabled: boolean;
  /** Windows 에서만 실제로 동작합니다 */
  available: boolean;
  /** 허용 시 사용할 수 있는 API 목록 (그대로 피클에게 보여줌) */
  endpoints: string[];
  note?: string;
}

export interface AppState {
  deviceName: string;
  version: string;
  platform: NodeJS.Platform;
  server: ServerState;
  tunnel: TunnelState;
  roots: AllowedRoot[];
  execMode: ExecMode;
  logs: RequestLogEntry[];
  pendingApprovals: ApprovalRequest[];
  dataDir: string;
  stats: ServerStats;
  screenCapture: ScreenCaptureState;
  screenControl: ScreenControlState;
  onboardingCompleted: boolean;
  /** 앱을 실행할 때 선택된 방식으로 터널까지 자동 시작 */
  autoStartTunnel: boolean;
  autoLaunch: boolean;
  /** 자동 시작 등록 실제 상태 설명 (레지스트리 경로 등) */
  autoLaunchDetail?: string;
  /** 자동 시작 등록·해제 실패 사유 */
  autoLaunchError?: string;
  update: UpdateState;
}

export interface ApprovalRequest {
  id: string;
  command: string;
  cwd: string;
  createdAt: number;
  expiresAt: number;
}

export interface OverlayPayload {
  title: string;
  detail?: string;
  kind: 'exec' | 'files' | 'screen' | 'info';
  token: number;
}

export interface ScreenPreview {
  ok: boolean;
  width: number;
  height: number;
  pngBase64?: string;
  error?: string;
}

/** 토글 하나를 실제로 반영한 결과 (성공·실패 사유를 UI 에 그대로 보여줌) */
export interface ToggleResult {
  ok: boolean;
  enabled: boolean;
  message: string;
  detail?: string;
}

export interface BridgeEventMap {
  log: RequestLogEntry;
  approval: ApprovalRequest;
  approvalResolved: { id: string; approved: boolean };
  tunnel: TunnelState;
  server: ServerState;
}

/** Renderer <-> main IPC channel names (keep in sync with preload). */
export const IPC = {
  stateGet: 'pl:state:get',
  stateUpdate: 'pl:state:update',
  logAppend: 'pl:log:append',
  rootsAdd: 'pl:roots:add',
  rootsRemove: 'pl:roots:remove',
  execMode: 'pl:exec:mode',
  tunnelStart: 'pl:tunnel:start',
  tunnelStop: 'pl:tunnel:stop',
  tunnelConfigure: 'pl:tunnel:configure',
  tunnelAutoStart: 'pl:tunnel:autostart',
  tailscaleCheck: 'pl:tailscale:check',
  tailscaleInstall: 'pl:tailscale:install',
  tailscaleLogin: 'pl:tailscale:login',
  cloudflaredInstall: 'pl:cloudflared:install',
  tokenRotate: 'pl:token:rotate',
  killSwitch: 'pl:killswitch',
  setDeviceName: 'pl:device:name',
  connectionInfo: 'pl:connection:info',
  copyText: 'pl:clipboard:copy',
  openExternal: 'pl:open:external',
  approvalRequest: 'pl:approval:request',
  approvalRespond: 'pl:approval:respond',
  screenToggle: 'pl:screen:toggle',
  screenPreview: 'pl:screen:preview',
  screenControlToggle: 'pl:input:toggle',
  autoLaunchToggle: 'pl:autolaunch:toggle',
  onboardingComplete: 'pl:onboarding:complete',
  onboardingRestart: 'pl:onboarding:restart',
  updateCheck: 'pl:update:check',
  updateDownload: 'pl:update:download',
  updateInstall: 'pl:update:install',
  updateState: 'pl:update:state',
  overlayShow: 'pl:overlay:show',
  overlayReady: 'pl:overlay:ready',
  overlayDone: 'pl:overlay:done',
  quit: 'pl:quit',
} as const;
