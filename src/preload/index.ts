import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC,
  type AppState,
  type ExecMode,
  type RequestLogEntry,
  type ApprovalRequest,
  type ScreenPreview,
  type TailscaleSetupResult,
  type TailscaleState,
  type ToggleResult,
  type TunnelConfigureRequest,
  type UpdateState,
} from '../shared/types.js';

const api = {
  getState: (): Promise<AppState> => ipcRenderer.invoke(IPC.stateGet),
  addRoots: (): Promise<AppState> => ipcRenderer.invoke(IPC.rootsAdd),
  removeRoot: (id: string): Promise<AppState> => ipcRenderer.invoke(IPC.rootsRemove, id),
  setExecMode: (mode: ExecMode): Promise<AppState> => ipcRenderer.invoke(IPC.execMode, mode),
  setDeviceName: (name: string): Promise<AppState> => ipcRenderer.invoke(IPC.setDeviceName, name),
  startTunnel: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(IPC.tunnelStart),
  stopTunnel: (): Promise<AppState> => ipcRenderer.invoke(IPC.tunnelStop),
  configureTunnel: (request: TunnelConfigureRequest): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IPC.tunnelConfigure, request),
  setAutoStartTunnel: (enabled: boolean): Promise<ToggleResult> => ipcRenderer.invoke(IPC.tunnelAutoStart, enabled),
  checkTailscale: (): Promise<TailscaleState> => ipcRenderer.invoke(IPC.tailscaleCheck),
  installTailscale: (): Promise<TailscaleSetupResult> => ipcRenderer.invoke(IPC.tailscaleInstall),
  loginTailscale: (): Promise<TailscaleSetupResult> => ipcRenderer.invoke(IPC.tailscaleLogin),
  installCloudflared: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke(IPC.cloudflaredInstall),
  rotateToken: (): Promise<AppState> => ipcRenderer.invoke(IPC.tokenRotate),
  killSwitch: (): Promise<AppState> => ipcRenderer.invoke(IPC.killSwitch),
  connectionInfo: (): Promise<string> => ipcRenderer.invoke(IPC.connectionInfo),
  copyText: (text?: string): Promise<boolean> => ipcRenderer.invoke(IPC.copyText, text),
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke(IPC.openExternal, url),
  respondApproval: (id: string, approved: boolean): Promise<boolean> => ipcRenderer.invoke(IPC.approvalRespond, id, approved),
  setScreenCapture: (enabled: boolean): Promise<AppState> => ipcRenderer.invoke(IPC.screenToggle, enabled),
  setScreenControl: (enabled: boolean): Promise<AppState> => ipcRenderer.invoke(IPC.screenControlToggle, enabled),
  previewScreen: (): Promise<ScreenPreview> => ipcRenderer.invoke(IPC.screenPreview),
  setAutoLaunch: (enabled: boolean): Promise<ToggleResult> => ipcRenderer.invoke(IPC.autoLaunchToggle, enabled),
  completeOnboarding: (completed = true): Promise<AppState> => ipcRenderer.invoke(IPC.onboardingComplete, completed),
  restartOnboarding: (): Promise<AppState> => ipcRenderer.invoke(IPC.onboardingRestart),
  checkUpdate: (): Promise<UpdateState> => ipcRenderer.invoke(IPC.updateCheck),
  downloadUpdate: (): Promise<UpdateState> => ipcRenderer.invoke(IPC.updateDownload),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke(IPC.updateInstall),
  quit: (): Promise<boolean> => ipcRenderer.invoke(IPC.quit),
  onStateUpdate: (callback: (state: AppState) => void) => {
    const listener = (_event: unknown, state: AppState) => callback(state);
    ipcRenderer.on(IPC.stateUpdate, listener);
    return () => {
      ipcRenderer.removeListener(IPC.stateUpdate, listener);
    };
  },
  onLog: (callback: (entry: RequestLogEntry) => void) => {
    const listener = (_event: unknown, entry: RequestLogEntry) => callback(entry);
    ipcRenderer.on(IPC.logAppend, listener);
    return () => {
      ipcRenderer.removeListener(IPC.logAppend, listener);
    };
  },
  onApproval: (callback: (request: ApprovalRequest) => void) => {
    const listener = (_event: unknown, request: ApprovalRequest) => callback(request);
    ipcRenderer.on(IPC.approvalRequest, listener);
    return () => {
      ipcRenderer.removeListener(IPC.approvalRequest, listener);
    };
  },
  onUpdate: (callback: (state: UpdateState) => void) => {
    const listener = (_event: unknown, state: UpdateState) => callback(state);
    ipcRenderer.on(IPC.updateState, listener);
    return () => {
      ipcRenderer.removeListener(IPC.updateState, listener);
    };
  },
};

export type PickleLinkApi = typeof api;

contextBridge.exposeInMainWorld('picklelink', api);
