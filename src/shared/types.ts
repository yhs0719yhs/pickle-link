export type ExecMode = 'off' | 'approve' | 'auto';

export type TunnelStatus = 'stopped' | 'starting' | 'running' | 'error';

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
}

export interface TunnelState {
  status: TunnelStatus;
  url: string;
  error?: string;
  progress?: number;
  cloudflared: CloudflaredState;
  downloading: boolean;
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
}

export interface ApprovalRequest {
  id: string;
  command: string;
  cwd: string;
  createdAt: number;
  expiresAt: number;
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
  quit: 'pl:quit',
} as const;
