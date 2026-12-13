export type ExecMode = 'off' | 'approve' | 'auto';

export type TunnelStatus = 'stopped' | 'starting' | 'running' | 'error';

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
