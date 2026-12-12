import { app, BrowserWindow, Tray, Menu, ipcMain, dialog, clipboard, nativeImage, safeStorage, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { BridgeServer } from './bridge/server.js';
import { QuickTunnel, downloadCloudflared, findCloudflared } from './cloudflared.js';
import { readConfig, writeConfig, type StoredConfig } from './config.js';
import { assertRootAllowed, PathGuardError } from './security/paths.js';
import { hashToken } from './security/token.js';
import { TRAY_ICON_DATA_URL } from './tray-icon.js';
import { createScreenHooks, previewScreen } from './capture.js';
import { DropletOverlay } from './overlay.js';
import { UpdateController } from './updater.js';
import {
  IPC,
  type AppState,
  type ApprovalRequest,
  type ExecMode,
  type OverlayPayload,
  type RequestLogEntry,
  type ScreenPreview,
  type TunnelState,
  type UpdateState,
} from '../shared/types.js';

const APP_VERSION = app.getVersion();
const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const LOG_LIMIT = 200;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let overlay: DropletOverlay | null = null;
let updater: UpdateController | null = null;
let quitting = false;
let dataDir = '';
let config: StoredConfig;

const tunnel = new QuickTunnel();
const logs: RequestLogEntry[] = [];
const pendingApprovals: ApprovalRequest[] = [];
let approvalWaiters = new Map<string, (approved: boolean) => void>();
let tunnelState: TunnelState = {
  status: 'stopped',
  url: '',
  cloudflared: { found: false },
  downloading: false,
};
let updateState: UpdateState = { status: 'idle', currentVersion: APP_VERSION };
let bridge: BridgeServer;
const screenHooks = createScreenHooks();

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function saveConfig(): void {
  try {
    writeConfig(dataDir, config);
  } catch (error) {
    console.error('config save failed', error);
  }
}

function encryptToken(token: string): string | undefined {
  try {
    if (!safeStorage.isEncryptionAvailable()) return undefined;
    return safeStorage.encryptString(token).toString('base64');
  } catch {
    return undefined;
  }
}

function decryptToken(sealed: string | undefined): string | null {
  if (!sealed) return null;
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
  } catch {
    return null;
  }
}

function persistToken(token: string): void {
  config.tokenHash = token ? hashToken(token) : undefined;
  config.tokenSealed = token ? encryptToken(token) : undefined;
  saveConfig();
}

function buildState(): AppState {
  return {
    deviceName: config.deviceName || os.hostname(),
    version: APP_VERSION,
    platform: process.platform,
    server: {
      running: bridge?.isRunning ?? false,
      port: bridge?.port ?? 0,
      localUrl: bridge?.localUrl ?? '',
      token: bridge?.currentToken ?? '',
      tokenCreatedAt: bridge?.tokenAge ?? Date.now(),
      startedAt: bridge?.startedAtMs ?? 0,
      uptimeSeconds: bridge?.uptimeSeconds ?? 0,
      persistentShell: bridge?.persistentShell ?? false,
    },
    tunnel: tunnelState,
    roots: bridge?.rootList ?? [],
    execMode: config.execMode,
    logs: [...logs],
    pendingApprovals: [...pendingApprovals],
    dataDir,
    stats: bridge?.stats ?? { total: 0, denied: 0, lastMs: 0, avgMs: 0 },
    screenCapture: {
      enabled: config.screenCaptureEnabled === true,
      available: bridge?.screenAvailable ?? true,
      note: process.platform === 'darwin' ? 'macOS는 시스템 설정에서 화면 기록 권한이 필요합니다.' : undefined,
    },
    onboardingCompleted: config.onboardingCompleted === true,
    autoLaunch: autoLaunchEnabled(),
    update: updateState,
  };
}

function pushState(): void {
  broadcast(IPC.stateUpdate, buildState());
  rebuildTrayMenu();
}

function logEntry(entry: RequestLogEntry): void {
  logs.unshift(entry);
  if (logs.length > LOG_LIMIT) logs.length = LOG_LIMIT;
  broadcast(IPC.logAppend, entry);
}

function setTunnelState(patch: Partial<TunnelState>): void {
  tunnelState = { ...tunnelState, ...patch };
  pushState();
}

function autoLaunchEnabled(): boolean {
  try {
    return app.getLoginItemSettings().openAtLogin === true;
  } catch {
    return config?.autoLaunched === true;
  }
}

function applyAutoLaunch(enabled: boolean): void {
  config.autoLaunched = enabled;
  saveConfig();
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: true,
      args: ['--hidden'],
    });
  } catch (error) {
    console.error('auto launch failed', error);
  }
}

/** 피클이 백그라운드 작업을 시작하면 모니터 위로 물방울 알림을 내려보냅니다. */
function droplet(payload: Omit<OverlayPayload, 'token'>): void {
  try {
    overlay?.show(payload);
  } catch (error) {
    console.error('overlay failed', error);
  }
}

async function startTunnel(): Promise<{ ok: boolean; message: string }> {
  if (!bridge?.isRunning) return { ok: false, message: '로컬 서버가 아직 시작되지 않았습니다.' };
  if (tunnel.running) return { ok: true, message: '이미 실행 중입니다.' };

  let binary = findCloudflared({ extraDirs: [path.join(dataDir, 'cloudflared')] });
  if (!binary.found || !binary.path) {
    setTunnelState({ status: 'error', error: 'cloudflared가 설치되어 있지 않습니다. "cloudflared 설치"를 먼저 눌러 주세요.' });
    return { ok: false, message: 'cloudflared가 필요합니다.' };
  }
  setTunnelState({ status: 'starting', error: undefined, cloudflared: { found: true, path: binary.path, source: binary.source } });
  tunnel.start(
    binary.path,
    bridge.localUrl,
    {
      onUrl: (url) => {
        bridge.setPublicUrl(url);
        setTunnelState({ status: 'running', url, error: undefined, protocol: tunnel.protocol });
      },
      onLine: (line) => console.log('[cloudflared]', line),
      onProtocol: (protocol) => setTunnelState({ protocol }),
      onUrlLost: (reason) => {
        // QUIC 폴백 등으로 기존 주소가 무효가 되면 로컬 주소로 되돌리고 다시 연결 중임을 알린다.
        bridge.setPublicUrl('');
        setTunnelState({ status: 'starting', url: '', error: undefined, protocol: tunnel.protocol });
        console.log('[cloudflared]', reason);
      },
      onExit: (code, error) => {
        if (tunnelState.status === 'running' || tunnelState.status === 'starting') {
          bridge.setPublicUrl('');
          setTunnelState({
            status: code === 0 ? 'stopped' : 'error',
            url: '',
            error: error ?? (code === 0 ? undefined : `cloudflared가 종료되었습니다 (code ${code}).`),
          });
        }
      },
    },
    // v0.2.1: 기본은 auto(http2) — 가정용 회선에서 UDP 7844 가 막혀도 안정적으로 뜸니다.
    { preferQuic: false },
  );
  return { ok: true, message: '터널을 시작하는 중입니다.' };
}

async function stopTunnel(): Promise<void> {
  await tunnel.stop();
  bridge.setPublicUrl('');
  if (tunnelState.status !== 'error') setTunnelState({ status: 'stopped', url: '', error: undefined, protocol: undefined });
  else setTunnelState({ status: 'stopped', url: '', protocol: undefined });
}

async function installCloudflared(): Promise<{ ok: boolean; message: string }> {
  if (tunnelState.downloading) return { ok: false, message: '이미 내려받는 중입니다.' };
  setTunnelState({ downloading: true, error: undefined, progress: 0 });
  try {
    const dest = path.join(dataDir, 'cloudflared');
    const file = await downloadCloudflared(dest, {
      onProgress: (received, total) => {
        if (total) {
          const pct = Math.round((received / total) * 100);
          setTunnelState({ downloading: true, progress: pct });
        }
      },
    });
    setTunnelState({ downloading: false, progress: undefined, cloudflared: { found: true, path: file, source: 'appdata' }, error: undefined });
    return { ok: true, message: 'cloudflared 설치 완료' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setTunnelState({ downloading: false, progress: undefined, error: `설치 실패: ${message}` });
    return { ok: false, message };
  }
}

async function killSwitch(): Promise<void> {
  await stopTunnel();
  bridge.revokeToken();
  persistToken('');
  pendingApprovals.length = 0;
  for (const [, resolve] of approvalWaiters) resolve(false);
  approvalWaiters = new Map();
  pushState();
  notify('긴급 차단', '터널을 끄고 토큰을 무효화했습니다. 다시 연결하려면 "연결 다시 만들기"를 누르세요.');
}

function notify(title: string, body: string): void {
  if (tray) tray.displayBalloon?.({ title, content: body });
}

async function reconnect(): Promise<void> {
  const token = bridge.rotateToken();
  persistToken(token);
  pushState();
}

function restrictRoots(roots: string[]): string[] {
  const out: string[] = [];
  for (const root of roots) {
    try {
      const clean = assertRootAllowed(root, process.platform);
      if (!out.some((r) => r.toLowerCase() === clean.toLowerCase())) out.push(clean);
    } catch (error) {
      const message = error instanceof PathGuardError ? error.message : String(error);
      dialog.showMessageBox({ type: 'warning', message: '폴더를 추가할 수 없습니다', detail: `${root}\n\n${message}` });
    }
  }
  return out;
}

function applyRoots(roots: string[]): void {
  config.roots = roots;
  bridge?.setRoots(roots);
  saveConfig();
  pushState();
}

async function addRootsInteractive(): Promise<AppState> {
  const options = {
    title: '피클이 접근할 폴더 선택',
    properties: ['openDirectory', 'multiSelections'] as const,
  };
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showOpenDialog(mainWindow, options as unknown as Electron.OpenDialogOptions)
    : await dialog.showOpenDialog(options as unknown as Electron.OpenDialogOptions);
  if (result.canceled || result.filePaths.length === 0) return buildState();
  const merged = restrictRoots([...config.roots, ...result.filePaths]);
  applyRoots(merged);
  return buildState();
}

function removeRoot(id: string): AppState {
  const target = bridge.rootList.find((r) => r.id === id);
  if (target) applyRoots(config.roots.filter((r) => r !== target.path));
  return buildState();
}

function setScreenCapture(enabled: boolean): AppState {
  config.screenCaptureEnabled = enabled;
  bridge.setScreenCaptureEnabled(enabled);
  saveConfig();
  pushState();
  return buildState();
}

function registerIpc(): void {
  ipcMain.handle(IPC.stateGet, () => buildState());

  ipcMain.handle(IPC.rootsAdd, async () => addRootsInteractive());

  ipcMain.handle(IPC.rootsRemove, (_e, id: string) => removeRoot(id));

  ipcMain.handle(IPC.execMode, (_e, mode: ExecMode) => {
    config.execMode = mode;
    bridge.setExecMode(mode);
    saveConfig();
    pushState();
    return buildState();
  });

  ipcMain.handle(IPC.setDeviceName, (_e, name: string) => {
    config.deviceName = String(name ?? '').slice(0, 64);
    bridge.setDeviceName(config.deviceName || os.hostname());
    saveConfig();
    pushState();
    return buildState();
  });

  ipcMain.handle(IPC.tunnelStart, () => startTunnel());
  ipcMain.handle(IPC.tunnelStop, async () => {
    await stopTunnel();
    return buildState();
  });
  ipcMain.handle(IPC.cloudflaredInstall, () => installCloudflared());

  ipcMain.handle(IPC.tokenRotate, async () => {
    await reconnect();
    return buildState();
  });

  ipcMain.handle(IPC.killSwitch, async () => {
    await killSwitch();
    return buildState();
  });

  ipcMain.handle(IPC.screenToggle, (_e, enabled: boolean) => setScreenCapture(enabled === true));

  ipcMain.handle(IPC.screenPreview, async (): Promise<ScreenPreview> => previewScreen(screenHooks, 640));

  ipcMain.handle(IPC.autoLaunchToggle, (_e, enabled: boolean) => {
    applyAutoLaunch(enabled === true);
    pushState();
    return buildState();
  });

  ipcMain.handle(IPC.onboardingComplete, (_e, completed: boolean) => {
    config.onboardingCompleted = completed !== false;
    saveConfig();
    pushState();
    return buildState();
  });

  ipcMain.handle(IPC.onboardingRestart, () => {
    config.onboardingCompleted = false;
    saveConfig();
    pushState();
    return buildState();
  });

  ipcMain.handle(IPC.updateCheck, async () => {
    const state = await updater?.check();
    return state ?? updateState;
  });
  ipcMain.handle(IPC.updateDownload, async () => {
    const state = await updater?.download();
    return state ?? updateState;
  });
  ipcMain.handle(IPC.updateInstall, () => {
    const started = updater?.install() ?? false;
    if (started) {
      quitting = true;
      app.quit();
    }
    return started;
  });

  ipcMain.handle(IPC.connectionInfo, () => bridge.connectionInfoText());

  ipcMain.handle(IPC.copyText, (_e, text?: string) => {
    clipboard.writeText(typeof text === 'string' && text.length > 0 ? text : bridge.connectionInfoText());
    notify('복사 완료', '연결 정보를 클립보드에 복사했습니다.');
    return true;
  });

  ipcMain.handle(IPC.openExternal, async (_e, url: string) => {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) await shell.openExternal(url);
    return true;
  });

  ipcMain.handle(IPC.approvalRespond, (_e, id: string, approved: boolean) => {
    const waiter = approvalWaiters.get(id);
    if (waiter) {
      approvalWaiters.delete(id);
      const idx = pendingApprovals.findIndex((p) => p.id === id);
      if (idx >= 0) pendingApprovals.splice(idx, 1);
      waiter(approved);
      bridge.respondApproval(id, approved);
      pushState();
      return true;
    }
    return bridge.respondApproval(id, approved);
  });

  ipcMain.handle(IPC.quit, () => {
    quitting = true;
    app.quit();
    return true;
  });
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const running = tunnelState.status === 'running';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'PickleLink 열기', click: () => showWindow() },
      { type: 'separator' },
      {
        label: '피클에게 보낼 연결 정보 복사',
        click: () => {
          clipboard.writeText(bridge.connectionInfoText());
          notify('복사 완료', '연결 정보를 클립보드에 복사했습니다.');
        },
      },
      { type: 'separator' },
      running
        ? { label: '터널 중지', click: () => void stopTunnel() }
        : { label: '터널 시작', click: () => void startTunnel() },
      {
        label: config.screenCaptureEnabled ? '화면 읽기 끄기' : '화면 읽기 켜기',
        click: () => setScreenCapture(config.screenCaptureEnabled !== true),
      },
      { label: '긴급 차단 (터널 끄기 + 토큰 폐기)', click: () => void killSwitch() },
      { type: 'separator' },
      {
        label: '완전 종료',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.setToolTip(`PickleLink — ${tunnelState.status === 'running' ? tunnelState.url : '연결 대기'}`);
}

function createTray(): void {
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.on('click', () => showWindow());
  rebuildTrayMenu();
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow(true);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(show = true): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 900,
    minHeight: 660,
    show,
    backgroundColor: '#08090d',
    title: 'PickleLink',
    icon: nativeImage.createFromDataURL(TRAY_ICON_DATA_URL),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // 트레이에서 다시 열었을 때도 대기 중인 승인 요청·로그가 최신 상태로 보이게 한다.
  mainWindow.on('show', () => {
    mainWindow?.flashFrame(false);
    pushState();
  });

  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow?.hide();
      notify('PickleLink는 계속 실행 중', '트레이 아이콘을 눌러 다시 열 수 있습니다.');
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (DEV_URL) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

async function bootstrap(): Promise<void> {
  dataDir = app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true });
  config = readConfig(dataDir, app.getPath('home'));

  if (!config.deviceName) {
    const host = os.hostname();
    config.deviceName = host.replace(/\.local$/i, '');
  }

  const storedToken = decryptToken(config.tokenSealed);
  const reuse = storedToken && config.tokenHash === hashToken(storedToken) ? storedToken : undefined;

  const cloudflared = findCloudflared({ extraDirs: [path.join(dataDir, 'cloudflared')] });
  tunnelState = { ...tunnelState, cloudflared: { found: cloudflared.found, path: cloudflared.path, source: cloudflared.source } };

  bridge = new BridgeServer({
    port: config.port,
    roots: config.roots,
    execMode: config.execMode,
    deviceName: config.deviceName,
    version: APP_VERSION,
    token: reuse,
    screenCaptureEnabled: config.screenCaptureEnabled === true,
    screen: screenHooks,
    onLog: logEntry,
    onActivity: (activity) => droplet({ title: '백그라운드 작업 시작', detail: activity.detail, kind: activity.kind }),
    requestApproval: (request) => {
      return new Promise<boolean>((resolve) => {
        pendingApprovals.push(request);
        approvalWaiters.set(request.id, resolve);
        broadcast(IPC.approvalRequest, request);
        pushState();
        notify('피클이 명령 실행을 요청했습니다', `${request.command.slice(0, 120)}\n앱 창에서 승인하거나 거부하세요.`);
        mainWindow?.flashFrame(true);
        const timer = setTimeout(() => {
          if (approvalWaiters.delete(request.id)) {
            const idx = pendingApprovals.findIndex((p) => p.id === request.id);
            if (idx >= 0) pendingApprovals.splice(idx, 1);
            resolve(false);
            pushState();
          }
        }, Math.max(5_000, request.expiresAt - Date.now()));
        timer.unref?.();
      });
    },
  });

  try {
    await bridge.start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox('로컬 서버 시작 실패', `PickleLink가 로컬 서버를 열지 못했습니다.\n${message}`);
  }

  if (!reuse) {
    persistToken(bridge.currentToken);
  } else {
    config.tokenHash = hashToken(reuse);
  }
  config.port = bridge.port;
  saveConfig();

  registerIpc();

  overlay = new DropletOverlay({
    preloadPath: path.join(__dirname, '../preload/overlay.js'),
    devUrl: DEV_URL,
  });
  overlay.create();

  updater = new UpdateController(
    (state) => {
      updateState = state;
      broadcast(IPC.updateState, state);
      broadcast(IPC.stateUpdate, buildState());
    },
    { autoCheck: config.updateAutoCheck !== false },
  );
  updater.init();
  updateState = updater.snapshot;

  const launchedHidden = process.argv.includes('--hidden') && config.onboardingCompleted === true;
  createWindow(!launchedHidden);
  createTray();

  if (config.tunnelAutoStart) {
    void startTunnel();
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    await bootstrap();
    app.on('activate', () => showWindow());
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  app.on('window-all-closed', () => {
    // 트레이에 상주하므로 창을 닫아도 종료하지 않는다 (macOS 트레이 미지원 시만 종료).
    if (process.platform === 'darwin' && tray === null) app.quit();
  });

  app.on('will-quit', () => {
    void tunnel.stop();
    void bridge?.stop();
    overlay?.destroy();
  });
}
