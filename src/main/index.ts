import { app, BrowserWindow, Tray, Menu, ipcMain, dialog, clipboard, nativeImage, safeStorage, shell, screen, systemPreferences } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { BridgeServer } from './bridge/server.js';
import { QuickTunnel, downloadCloudflared, findCloudflared } from './cloudflared.js';
import { NamedTunnel } from './named-tunnel.js';
import { TailscaleTunnel, findTailscale, readTailscaleStatus, runTailscaleCommand } from './tailscale.js';
import { TailscaleSetupRunner, waitForTailscaleRunning } from './tailscale-setup.js';
import { waitForTailscaleReady, BOOT_TAILSCALE_WINDOW_MS } from './tailscale-watch.js';
import { planAutoStart, planAutoStartAfterWait, autoStartRetryPlan, tailscaleAutoStartNotice, tailscaleBootTimeoutNotice } from './tunnel-autostart.js';
import { extractTailscaleAuthUrl, tailscaleDownloadUrl, tailscaleInstallHint, tailscaleManualInstallHint } from '../shared/tailscale.js';
import {
  TAILSCALE_LOGIN_HINT,
  TunnelConfigError,
  checkNamedTunnelPrereq,
  maskSecret,
  resolveTunnelDraft,
  tunnelModeLabel,
  type TunnelSettings,
} from './tunnel-modes.js';
import { readConfig, writeConfig, type StoredConfig } from './config.js';
import { assertRootAllowed, PathGuardError } from './security/paths.js';
import { hashToken } from './security/token.js';
import { TRAY_ICON_DATA_URL } from './tray-icon.js';
import { createScreenHooks, previewScreen } from './capture.js';
import { DropletOverlay } from './overlay.js';
import { UpdateController } from './updater.js';
import { shouldStartHidden } from './launch.js';
import { resolveLaunchTarget, runReg, WindowsLoginItem, MacLoginItem, type LoginItemController, type LoginItemStatus } from './autolaunch.js';
import { createInputHooks } from './input/index.js';
import type { DisplayGeometry } from './input/types.js';
import {
  IPC,
  type AppState,
  type ApprovalRequest,
  type ExecMode,
  type OverlayPayload,
  type RequestLogEntry,
  type ScreenPreview,
  type TailscaleSetupResult,
  type TailscaleState,
  type ToggleResult,
  type TunnelConfigureRequest,
  type TunnelMode,
  type TunnelState,
  type UpdateState,
} from '../shared/types.js';

const APP_VERSION = app.getVersion();
const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const LOG_LIMIT = 200;
/** 렌더러가 준비되지 않아도 이 시간이 지나면 창을 띄웁니다(흰 창에 갇히지 않게). */
const WINDOW_REVEAL_FALLBACK_MS = 2_500;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let overlay: DropletOverlay | null = null;
let updater: UpdateController | null = null;
let quitting = false;
let dataDir = '';
let config: StoredConfig;
let ipcRegistered = false;
/** 앱이 준비되기 전에 "창을 열어 달라"는 요청(두 번째 실행·업데이트 후 재실행)이 왔는지 */
let pendingShow = false;

const quickTunnel = new QuickTunnel();
const tailscaleSetup = new TailscaleSetupRunner();
const namedTunnel = new NamedTunnel();
const tailscaleTunnel = new TailscaleTunnel();
let tailscaleState: TailscaleState = { installed: false, loggedIn: false };
/** 진행 중인 Tailscale 상태 확인 (동시에 여러 번 실행하지 않게 묶어 둡니다) */
let tailscaleCheckTask: Promise<TailscaleState> | null = null;
/** 진행 중인 로그인 작업 (중복 실행 방지) */
let tailscaleLoginTask: Promise<void> | null = null;
/** 부팅 직후 Tailscale 준비를 기다리는 작업 (자동 시작과 화면이 같은 작업을 공유) */
let tailscaleBootTask: Promise<Awaited<ReturnType<typeof waitForTailscaleReady>>> | null = null;
let lastTailscaleBroadcast = 0;
const logs: RequestLogEntry[] = [];
const pendingApprovals: ApprovalRequest[] = [];
let approvalWaiters = new Map<string, (approved: boolean) => void>();
let tunnelState: TunnelState = {
  status: 'stopped',
  url: '',
  cloudflared: { found: false },
  downloading: false,
  mode: 'quick',
};
let updateState: UpdateState = { status: 'idle', currentVersion: APP_VERSION };
let bridge: BridgeServer;
const screenHooks = createScreenHooks();
let inputHooks: ReturnType<typeof createInputHooks> | null = null;
let loginItem: LoginItemController | null = null;
let autoLaunchInfo: LoginItemStatus = { enabled: false, detail: '확인 전' };

/** 트레이·UI 에 보여줄 자동 실행 이름 (macOS 는 로그인 항목이 부르는 이름이 다릅니다) */
function autoLaunchName(): string {
  return process.platform === 'darwin' ? '로그인 시 자동 실행' : 'Windows 시작 시 자동 실행';
}

/** macOS 화면 기록 권한 상태를 화면 안내에 곁들입니다. */
function macScreenCaptureNote(): string {
  const base = 'macOS는 시스템 설정 → 개인정보 보호 및 보안 → 화면 기록에서 PickleLink를 허용한 뒤 앱을 다시 켜야 합니다.';
  try {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status === 'granted') return 'macOS 화면 기록 권한이 허용되어 있습니다.';
    if (status === 'denied' || status === 'restricted') return `${base} (현재 권한이 거부되어 있습니다)`;
  } catch {
    /* 권한 상태를 읽지 못하면 기본 안내만 보여줍니다 */
  }
  return base;
}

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

function displayGeometries(): DisplayGeometry[] {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    label: display.label || undefined,
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    scaleFactor: display.scaleFactor,
    primary: display.id === primary.id,
  }));
}

function buildState(): AppState {
  const mode: TunnelMode = config.tunnelMode ?? 'quick';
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
    tunnel: {
      ...tunnelState,
      mode,
      fixedUrl:
        mode === 'tailscale-funnel'
          ? tunnelState.fixedUrl || tailscaleState.publicUrl
          : config.tunnelPublicUrl || undefined,
      tokenSaved: Boolean(config.tunnelTokenSealed),
      tokenMasked: storedTunnelTokenMask(),
      http2: config.tunnelHttp2 === true,
      tailscale: tailscaleState,
    },
    roots: bridge?.rootList ?? [],
    execMode: config.execMode,
    logs: [...logs],
    pendingApprovals: [...pendingApprovals],
    dataDir,
    stats: bridge?.stats ?? { total: 0, denied: 0, lastMs: 0, avgMs: 0 },
    screenCapture: {
      enabled: config.screenCaptureEnabled === true,
      available: bridge?.screenAvailable ?? true,
      note: process.platform === 'darwin' ? macScreenCaptureNote() : undefined,
    },
    screenControl: {
      enabled: config.screenControlEnabled === true,
      available: inputHooks?.available ?? process.platform === 'win32',
      endpoints: ['POST /api/input/mouse', 'POST /api/input/keyboard', 'GET /api/input/displays'],
      note:
        process.platform === 'win32'
          ? '커서 이동·클릭·드래그·스크롤과 글자 입력·단축키를 허용합니다. 입력한 내용은 로그에 남기지 않습니다.'
          : '원격 마우스·키보드 조작은 Windows에서만 동작합니다.',
    },
    onboardingCompleted: config.onboardingCompleted === true,
    autoStartTunnel: config.autoStartTunnel === true,
    autoLaunch: autoLaunchInfo.enabled,
    autoLaunchDetail: autoLaunchInfo.detail,
    autoLaunchError: autoLaunchInfo.error,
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

function storedTunnelTokenMask(): string | undefined {
  const token = decryptToken(config.tunnelTokenSealed);
  return token ? maskSecret(token) : undefined;
}

function tunnelSettings(): TunnelSettings {
  return {
    mode: config.tunnelMode ?? 'quick',
    publicUrl: config.tunnelPublicUrl ?? '',
    http2: config.tunnelHttp2 === true,
  };
}

function activeTunnelRunning(): boolean {
  return quickTunnel.running || namedTunnel.running || tailscaleTunnel.running;
}

/** 실제 로그인 항목(레지스트리)을 다시 읽어 상태를 갱신합니다. */
async function refreshAutoLaunch(): Promise<LoginItemStatus> {
  if (loginItem) {
    autoLaunchInfo = await loginItem.status();
    return autoLaunchInfo;
  }
  try {
    autoLaunchInfo = {
      enabled: app.getLoginItemSettings().openAtLogin === true,
      detail: app.getPath('exe'),
    };
  } catch (error) {
    autoLaunchInfo = { enabled: false, detail: '상태를 확인하지 못했습니다', error: error instanceof Error ? error.message : String(error) };
  }
  return autoLaunchInfo;
}

/**
 * Windows 시작 시 자동 실행을 켜고 끕니다.
 *
 * - 포터블 빌드는 실제 배포된 .exe 경로(PORTABLE_EXECUTABLE_FILE)를 등록합니다.
 * - 레지스트리에 직접 쓴 뒤 다시 읽어 실제 반영 여부를 확인하고, 실패하면 사유를 돌려줍니다.
 */
async function applyAutoLaunch(enabled: boolean): Promise<ToggleResult> {
  const name = autoLaunchName();
  try {
    if (loginItem) {
      const status = enabled ? await loginItem.enable() : await loginItem.disable();
      autoLaunchInfo = status;
      // Windows 는 Electron 쪽 등록도 같은 실행 파일로 맞춰 둡니다(다른 도구가 읽는 값).
      // macOS 는 LaunchAgent plist 가 유일한 등록처라 setLoginItemSettings 를 중복해 부르지 않습니다.
      try {
        if (process.platform === 'win32' && loginItem instanceof WindowsLoginItem) {
          app.setLoginItemSettings({ openAtLogin: enabled, path: loginItem.executable, args: ['--hidden'] });
        }
      } catch (error) {
        console.error('setLoginItemSettings failed', error);
      }
      config.autoLaunched = status.enabled;
      saveConfig();
      pushState();
      const ok = status.enabled === enabled;
      return {
        ok,
        enabled: status.enabled,
        message: ok
          ? enabled
            ? `${name}을 켰습니다. 다음 로그인부터 트레이에서 조용히 시작합니다.`
            : `${name}을 껐습니다.`
          : enabled
            ? '자동 실행을 켜지 못했습니다.'
            : '자동 실행을 끄지 못했습니다.',
        detail: status.error ? `${status.detail} — ${status.error}` : status.detail,
      };
    }

    app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: enabled });
    const state = await refreshAutoLaunch();
    pushState();
    const ok = state.enabled === enabled;
    return {
      ok,
      enabled: state.enabled,
      message: ok ? (enabled ? '로그인 시 자동 실행을 켰습니다.' : '자동 실행을 껐습니다.') : '자동 실행 설정을 반영하지 못했습니다.',
      detail: state.error ? `${state.detail} — ${state.error}` : state.detail,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('auto launch failed', error);
    await refreshAutoLaunch();
    pushState();
    return { ok: false, enabled: autoLaunchInfo.enabled, message: '자동 실행 설정에 실패했습니다.', detail: message };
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
  if (activeTunnelRunning()) return { ok: true, message: '이미 실행 중입니다.' };

  const mode: TunnelMode = config.tunnelMode ?? 'quick';
  setTunnelState({ status: 'starting', error: undefined, url: '', mode, progress: undefined, notice: undefined });
  if (mode === 'cloudflare-named') return startNamedTunnel();
  if (mode === 'tailscale-funnel') return startTailscaleTunnel();
  return startQuickTunnel();
}

/** 기본값: cloudflared Quick Tunnel (주소가 매번 바뀝니다). */
function startQuickTunnel(): { ok: boolean; message: string } {
  const binary = findCloudflared({ extraDirs: [path.join(dataDir, 'cloudflared')] });
  if (!binary.found || !binary.path) {
    setTunnelState({ status: 'error', error: 'cloudflared가 설치되어 있지 않습니다. "cloudflared 설치"를 먼저 눌러 주세요.' });
    return { ok: false, message: 'cloudflared가 필요합니다.' };
  }
  setTunnelState({
    status: 'starting',
    error: undefined,
    cloudflared: { found: true, path: binary.path, source: binary.source },
    mode: 'quick',
  });
  quickTunnel.start(
    binary.path,
    bridge.localUrl,
    {
      onUrl: (url) => {
        bridge.setPublicUrl(url);
        setTunnelState({ status: 'running', url, error: undefined, protocol: quickTunnel.protocol });
      },
      onLine: (line) => console.log('[cloudflared]', line),
      onProtocol: (protocol) => setTunnelState({ protocol }),
      onUrlLost: (reason) => {
        // QUIC 폴백 등으로 기존 주소가 무효가 되면 로컬 주소로 되돌리고 다시 연결 중임을 알린다.
        bridge.setPublicUrl('');
        setTunnelState({ status: 'starting', url: '', error: undefined, protocol: quickTunnel.protocol });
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

/** Cloudflare Named Tunnel: 저장한 터널 토큰 + 고정 주소로 같은 HTTPS 주소를 계속 씁니다. */
async function startNamedTunnel(): Promise<{ ok: boolean; message: string }> {
  const settings = tunnelSettings();
  const token = decryptToken(config.tunnelTokenSealed);
  const prereq = checkNamedTunnelPrereq(settings, Boolean(token));
  if (!prereq.ok || !prereq.publicUrl || !token) {
    const message = prereq.message ?? '고정 터널 설정을 확인해 주세요.';
    setTunnelState({ status: 'error', url: '', error: message });
    return { ok: false, message };
  }

  const binary = findCloudflared({ extraDirs: [path.join(dataDir, 'cloudflared')] });
  if (!binary.found || !binary.path) {
    const message = 'cloudflared가 설치되어 있지 않습니다. "cloudflared 설치"를 먼저 눌러 주세요.';
    setTunnelState({ status: 'error', url: '', error: message });
    return { ok: false, message };
  }

  const publicUrl = prereq.publicUrl;
  const protocol = settings.http2 ? 'http2' : 'auto';
  // v0.2.6: 터널이 뜨기 전에 Host 허용 목록에 넣어 두어, 첫 요청이 421 로 막히지 않게 합니다.
  bridge.allowTunnelHost(publicUrl);
  setTunnelState({
    status: 'starting',
    error: undefined,
    url: '',
    protocol,
    fixedUrl: publicUrl,
    cloudflared: { found: true, path: binary.path, source: binary.source },
  });

  namedTunnel.start(
    binary.path,
    { token, publicUrl, protocol, connectTimeoutMs: 30_000 },
    {
      onConnected: (url) => {
        bridge.setPublicUrl(url);
        setTunnelState({ status: 'running', url, error: undefined, protocol, fixedUrl: url });
      },
      onLine: (line) => console.log('[cloudflared:named]', line),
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
      onTimeout: (detail) => {
        bridge.setPublicUrl('');
        void namedTunnel.stop();
        setTunnelState({
          status: 'error',
          url: '',
          error: `고정 터널 연결을 확인하지 못했습니다. 터널 토큰·고정 주소와 Cloudflare 터널 상태를 확인해 주세요. ${detail}`,
        });
      },
    },
  );
  return { ok: true, message: 'Cloudflare 고정 터널을 연결하는 중입니다.' };
}

/** Tailscale Funnel: tailnet DNSName 으로 443 HTTPS 주소를 엽니다. */
async function startTailscaleTunnel(): Promise<{ ok: boolean; message: string }> {
  const found = findTailscale();
  if (!found.found || !found.path) {
    const message = `Tailscale이 설치되어 있지 않습니다. ${tailscaleInstallHint()} 로 설치한 뒤 다시 시도해 주세요.`;
    tailscaleState = { installed: false, loggedIn: false, checkedAt: Date.now(), error: message };
    setTunnelState({ status: 'error', url: '', error: message, tailscale: tailscaleState });
    return { ok: false, message: 'Tailscale이 필요합니다.' };
  }

  const status = await readTailscaleStatus(found.path);
  tailscaleState = status;
  setTunnelState({ tailscale: status });
  if (!status.loggedIn) {
    const message =
      status.error ?? `Tailscale에 로그인되어 있지 않습니다. ${TAILSCALE_LOGIN_HINT} 를 눌러 로그인해 주세요.`;
    setTunnelState({ status: 'error', url: '', error: message });
    return { ok: false, message };
  }

  if (status.publicUrl) bridge.allowTunnelHost(status.publicUrl);
  const result = await tailscaleTunnel.start(
    found.path,
    bridge.port,
    {
      onLine: (line) => console.log('[tailscale]', line),
      onAuthUrl: (url) => {
        tailscaleState = { ...tailscaleState, authUrl: url, authKind: 'funnel' };
        pushTailscaleState(true);
      },
    },
    { status },
  );
  if (!result.ok || !result.url) {
    const message = result.error ?? 'Tailscale Funnel을 열지 못했습니다.';
    const authUrl = result.authUrl ?? tailscaleTunnel.authUrl;
    tailscaleState = {
      ...tailscaleState,
      authUrl: authUrl || tailscaleState.authUrl,
      authKind: authUrl ? 'funnel' : tailscaleState.authKind,
      error: message,
      checkedAt: Date.now(),
    };
    setTunnelState({ status: 'error', url: '', error: message, tailscale: tailscaleState });
    return { ok: false, message };
  }

  bridge.setPublicUrl(result.url);
  tailscaleState = { ...status, publicUrl: result.url, authUrl: undefined, authKind: undefined, error: undefined, checkedAt: Date.now() };
  setTunnelState({
    status: 'running',
    url: result.url,
    error: undefined,
    protocol: 'funnel',
    fixedUrl: result.url,
    tailscale: tailscaleState,
  });
  return { ok: true, message: `Tailscale Funnel이 열렸습니다: ${result.url}` };
}

async function stopTunnel(): Promise<void> {
  await Promise.all([quickTunnel.stop(), namedTunnel.stop(), tailscaleTunnel.stop()]);
  bridge.setPublicUrl('');
  setTunnelState({ status: 'stopped', url: '', error: undefined, protocol: undefined, notice: undefined });
}

/** 터널 방식·토큰·고정 주소를 저장합니다. 토큰은 OS 암호화(safeStorage)로만 저장합니다. */
async function configureTunnel(draft: TunnelConfigureRequest): Promise<{ ok: boolean; message: string }> {
  try {
    const resolved = resolveTunnelDraft(tunnelSettings(), draft ?? {});
    const modeChanged = resolved.settings.mode !== (config.tunnelMode ?? 'quick');
    if (resolved.token) {
      const sealed = encryptToken(resolved.token);
      if (!sealed) {
        return { ok: false, message: '토큰을 OS 암호화로 저장하지 못했습니다. 이 환경에서는 터널 토큰을 저장할 수 없습니다.' };
      }
      config.tunnelTokenSealed = sealed;
    } else if (resolved.clearToken) {
      config.tunnelTokenSealed = undefined;
    }
    config.tunnelMode = resolved.settings.mode;
    config.tunnelPublicUrl = resolved.settings.publicUrl;
    config.tunnelHttp2 = resolved.settings.http2;
    saveConfig();
    if (modeChanged && activeTunnelRunning()) await stopTunnel();
    pushState();
    // Tailscale 방식을 고르면 설치·로그인 상태를 바로 읽어 버튼을 맞춥니다.
    if (resolved.settings.mode === 'tailscale-funnel') void checkTailscale();
    return { ok: true, message: '터널 설정을 저장했습니다.' };
  } catch (error) {
    const message =
      error instanceof TunnelConfigError
        ? error.message
        : error instanceof Error
          ? error.message
          : '터널 설정을 저장하지 못했습니다.';
    return { ok: false, message };
  }
}

/**
 * "앱 실행 시 터널 자동 시작" 설정을 저장합니다.
 * 켤 때 터널이 꺼져 있으면 지금 한 번 열어, 다음 실행까지 기다리지 않아도 되게 합니다.
 */
async function setAutoStartTunnel(enabled: boolean): Promise<ToggleResult> {
  const next = enabled === true;
  config.autoStartTunnel = next;
  saveConfig();
  let message = next
    ? `앱을 실행하면 ${tunnelModeLabel(config.tunnelMode ?? 'quick')} 터널도 자동으로 엽니다.`
    : '앱 실행 시 터널 자동 시작을 껐습니다.';
  if (next && bridge?.isRunning && !activeTunnelRunning()) {
    const result = await startTunnel();
    message = result.ok ? `${message} ${result.message}` : `${message} 지금은 열지 못했습니다 — ${result.message}`;
  }
  pushState();
  return { ok: true, enabled: config.autoStartTunnel === true, message };
}

/** 마지막 줄만 짧게 (winget/tailscale 출력을 그대로 화면에 쏟지 않게) */
function lastOutputLine(text: string): string {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return (lines[lines.length - 1] ?? '').slice(0, 200);
}

/** 진행 로그는 매우 자주 오므로 화면 방송만 300ms 에 한 번 합니다(트레이 재구성 제외). */
function pushTailscaleState(force = false): void {
  const now = Date.now();
  if (!force && now - lastTailscaleBroadcast < 300) return;
  lastTailscaleBroadcast = now;
  broadcast(IPC.stateUpdate, buildState());
}

function patchTailscaleState(patch: Partial<TailscaleState>, options: { force?: boolean } = {}): TailscaleState {
  tailscaleState = { ...tailscaleState, ...patch };
  pushTailscaleState(options.force === true);
  return tailscaleState;
}

/** 설치 직후에는 서비스·바이너리가 늦게 올라올 수 있어 몇 번 다시 찾아봅니다. */
async function waitForTailscaleBinary(attempts = 6, intervalMs = 1_500): Promise<ReturnType<typeof findTailscale>> {
  for (let index = 0; index < attempts; index += 1) {
    const found = findTailscale();
    if (found.found) return found;
    if (index < attempts - 1) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return findTailscale();
}

/** Tailscale 상태를 읽어 화면에 반영합니다. */
async function readTailscaleAndPublish(binPath: string, timeoutMs = 8_000): Promise<TailscaleState> {
  const status = await readTailscaleStatus(binPath, timeoutMs);
  tailscaleState = {
    ...status,
    busy: tailscaleState.busy,
    detail: tailscaleState.detail,
    progress: tailscaleState.progress,
    checking: false,
    // 로그인되면 로그인 안내 링크는 더 보여줄 필요가 없습니다.
    authUrl: status.loggedIn ? undefined : tailscaleState.authUrl,
    authKind: status.loggedIn ? undefined : tailscaleState.authKind,
  };
  pushTailscaleState(true);
  return tailscaleState;
}

/** Tailscale CLI 설치·로그인 상태를 확인해 상태 배지에 반영합니다. */
async function runTailscaleCheck(): Promise<TailscaleState> {
  // 읽는 동안 UI 가 "로그인 안 됨"으로 단정하지 않게 확인 중임을 먼저 알립니다.
  if (tailscaleState.installed && !tailscaleState.checking) {
    tailscaleState = { ...tailscaleState, checking: true };
    pushTailscaleState(true);
  }
  const found = findTailscale();
  if (!found.found || !found.path) {
    tailscaleState = {
      ...tailscaleState,
      installed: false,
      path: undefined,
      loggedIn: false,
      dnsName: undefined,
      publicUrl: undefined,
      checkedAt: Date.now(),
      checking: false,
      detail: tailscaleState.busy ? tailscaleState.detail : undefined,
      error: `Tailscale이 설치되어 있지 않습니다. ${tailscaleInstallHint()}`,
    };
    pushTailscaleState(true);
    return tailscaleState;
  }
  return readTailscaleAndPublish(found.path);
}

/** 여러 화면·이벤트가 동시에 상태를 요청해도 CLI 를 한 번만 실행하게 묶습니다. */
async function checkTailscale(): Promise<TailscaleState> {
  if (tailscaleCheckTask) return tailscaleCheckTask;
  const task = runTailscaleCheck();
  tailscaleCheckTask = task;
  try {
    return await task;
  } finally {
    if (tailscaleCheckTask === task) tailscaleCheckTask = null;
  }
}

/**
 * 마지막 확인이 오래됐고 아직 로그인 전이면 조용히 다시 읽습니다.
 * 화면이 처음 상태를 읽을 때(state:get)·창을 다시 열 때 같이 불러,
 * "상태 새로고침"을 누르지 않아도 최신 상태가 되게 합니다.
 */
function requestTailscaleRefreshIfStale(maxAgeMs = 4_000): void {
  if (!tailscaleState.installed || tailscaleState.loggedIn) return;
  if (tailscaleState.busy || tailscaleState.checking || tailscaleCheckTask) return;
  if (Date.now() - (tailscaleState.checkedAt ?? 0) < maxAgeMs) return;
  void checkTailscale();
}

/**
 * 앱을 켠 직후 Windows 에서는 tailscaled 서비스가 늦게 올라와 `Starting`·연결 실패를
 * 돌려주는 경우가 있습니다. 결론(Running 또는 확실한 미로그인)이 날 때까지 다시 읽어,
 * 사용자가 새로고침을 누르지 않아도 바로 로그인됨으로 보이게 합니다.
 *
 * v0.2.6: PC 를 처음 켠 직후처럼 서비스가 몇 분 늦게 올라오는 경우까지 기다립니다
 * (최대 BOOT_TAILSCALE_WINDOW_MS). 화면 표시와 "앱 실행 시 터널 자동 시작"이
 * 같은 작업을 공유해, Tailscale 이 늦게 올라와도 한 번만 읽고 함께 깨어납니다.
 */
function ensureTailscaleBootWatch(binPath: string): Promise<Awaited<ReturnType<typeof waitForTailscaleReady>>> {
  if (tailscaleBootTask) return tailscaleBootTask;
  const task = waitForTailscaleReady({
    readStatus: () => readTailscaleAndPublish(binPath),
    windowMs: BOOT_TAILSCALE_WINDOW_MS,
    shouldStop: () => tailscaleLoginTask !== null || tailscaleSetup.running,
  }).catch((error) => {
    console.error('tailscale boot watch failed', error);
    return { state: tailscaleState, attempts: 0, ready: tailscaleState.loggedIn, stopped: false, elapsedMs: 0 };
  });
  tailscaleBootTask = task;
  return task;
}

/** 설치 직후·부팅 직후에는 CLI 경로가 잠시 안 보일 수 있어 조금 더 찾아봅니다. */
async function findTailscaleForBoot(): Promise<{ found: boolean; path?: string }> {
  const found = findTailscale();
  if (found.found && found.path) return found;
  const retried = await waitForTailscaleBinary(4, 2_000);
  if (retried.found && retried.path) {
    tailscaleState = {
      ...tailscaleState,
      installed: true,
      path: retried.path,
      checking: true,
      checkedAt: Date.now(),
    };
    pushTailscaleState(true);
  }
  return retried;
}

/** 앱 실행 시 터널 자동 시작 (v0.2.6) — 준비물이 없으면 팝업 없이 안내만 남깁니다. */
async function autoStartTunnelOnLaunch(): Promise<void> {
  const mode: TunnelMode = config.tunnelMode ?? 'quick';
  const plan = planAutoStart({
    enabled: config.autoStartTunnel === true,
    mode,
    bridgeRunning: bridge?.isRunning === true,
    cloudflaredFound: tunnelState.cloudflared.found,
    cloudflareTokenSaved: Boolean(config.tunnelTokenSealed),
    cloudflarePublicUrl: config.tunnelPublicUrl ?? '',
    tailscale: tailscaleState,
  });

  if (plan.action === 'skip') {
    if (plan.notice) setTunnelState({ notice: plan.notice });
    return;
  }

  if (plan.action === 'wait-tailscale') {
    const found = await findTailscaleForBoot();
    const binPath = found.path;
    if (!found.found || !binPath) {
      setTunnelState({ status: 'stopped', url: '', notice: tailscaleAutoStartNotice(tailscaleState) });
      return;
    }
    // "컴퓨터를 켜면 잠시 있다 Tailscale 이 올라오면 자동으로 켜지기" — 최대 몇 분 기다립니다.
    setTunnelState({ notice: plan.message, error: undefined });
    const waited = await ensureTailscaleBootWatch(binPath);
    const decision = planAutoStartAfterWait({
      enabled: config.autoStartTunnel === true,
      alreadyRunning: activeTunnelRunning(),
      loggedIn: waited.state?.loggedIn === true,
      state: waited.state ?? tailscaleState,
      waitedMinutes: Math.max(1, Math.round((waited.elapsedMs || BOOT_TAILSCALE_WINDOW_MS) / 60_000)),
    });
    if (!decision.start) {
      const notice = decision.notice ?? tailscaleBootTimeoutNotice(waited.state ?? tailscaleState);
      if (notice) setTunnelState({ status: 'stopped', url: '', notice });
      return;
    }
  }

  // 부팅 직후엔 `tailscale funnel` 이 서비스 준비 직후라 잠깐 실패할 수 있어 몇 번 다시 시도합니다.
  for (let attempt = 0; ; attempt += 1) {
    const result = await startTunnel();
    if (result.ok) return;
    // startTunnel 이 이미 오류 상태와 안내 문구를 넣습니다. 자동 시작 때는 팝업을 띄우지 않습니다.
    console.log('[autostart] tunnel start failed:', result.message);
    const retry = autoStartRetryPlan(attempt);
    if (!retry.retry) return;
    if (config.autoStartTunnel !== true || activeTunnelRunning()) return;
    setTunnelState({ notice: `앱 실행 시 자동 시작: 터널을 다시 시도합니다 (${Math.round(retry.delayMs / 1000)}초 뒤).` });
    await new Promise((resolve) => setTimeout(resolve, retry.delayMs));
    if (config.autoStartTunnel !== true || activeTunnelRunning()) return;
  }
}

/**
 * Tailscale 원클릭 설치 — Windows 에서 winget 으로 설치하고, 끝나면 상태를 다시 읽습니다.
 * winget 이 없거나 실패하면 공식 설치 페이지로 안내합니다(설치 자체는 사용자가 직접).
 */
async function installTailscale(): Promise<TailscaleSetupResult> {
  const platform = process.platform;
  const downloadUrl = tailscaleDownloadUrl(platform);
  if (tailscaleSetup.running) {
    return { ok: false, message: 'Tailscale 설치·로그인이 이미 진행 중입니다. 잠시만 기다려 주세요.' };
  }
  if (platform !== 'win32') {
    return {
      ok: false,
      manual: true,
      downloadUrl,
      message: tailscaleManualInstallHint(platform),
    };
  }
  if (findTailscale().found) {
    await checkTailscale();
    return { ok: true, message: 'Tailscale이 이미 설치되어 있습니다. 필요하면 "Tailscale 로그인"을 눌러 주세요.' };
  }

  const winget = await runTailscaleCommand('winget', ['--version'], 20_000);
  if (winget.code !== 0) {
    const detail = lastOutputLine(winget.stderr || winget.error || '');
    tailscaleState = {
      ...tailscaleState,
      installed: false,
      loggedIn: false,
      checkedAt: Date.now(),
      busy: undefined,
      progress: undefined,
      error: `winget을 실행하지 못했습니다. ${downloadUrl} 에서 설치 파일을 받아 실행해 주세요.${detail ? ` (${detail})` : ''}`,
    };
    pushTailscaleState(true);
    return {
      ok: false,
      manual: true,
      downloadUrl,
      message: 'winget을 찾지 못했습니다. 공식 설치 파일로 설치해 주세요.',
    };
  }

  patchTailscaleState(
    {
      installed: false,
      loggedIn: false,
      busy: 'install',
      progress: undefined,
      detail: 'winget으로 Tailscale을 설치하는 중…',
      error: undefined,
      authUrl: undefined,
      authKind: undefined,
    },
    { force: true },
  );

  const result = await tailscaleSetup.install({
    onLine: (line) => patchTailscaleState({ detail: line.slice(0, 200) }),
    onProgress: (percent) => patchTailscaleState({ progress: percent }),
  });

  const found = await waitForTailscaleBinary();
  if (found.found && found.path) {
    const status = await readTailscaleStatus(found.path);
    tailscaleState = {
      ...status,
      busy: undefined,
      detail: undefined,
      progress: undefined,
      authUrl: undefined,
      authKind: undefined,
      error: status.error,
      checkedAt: Date.now(),
    };
    pushTailscaleState(true);
    return {
      ok: true,
      message: status.loggedIn
        ? `Tailscale 설치·로그인 완료 — ${status.publicUrl ?? 'tailnet 주소'} 로 Funnel을 열 수 있습니다.`
        : 'Tailscale 설치를 마쳤습니다. 이제 "Tailscale 로그인"을 눌러 주세요.',
    };
  }

  const detail = lastOutputLine(result.stderr || result.error || '');
  tailscaleState = {
    ...tailscaleState,
    installed: false,
    loggedIn: false,
    busy: undefined,
    progress: undefined,
    checkedAt: Date.now(),
    error: `winget 설치가 끝났지만 Tailscale을 찾지 못했습니다. ${downloadUrl} 에서 직접 설치해 주세요.${detail ? ` (${detail})` : ''}`,
  };
  pushTailscaleState(true);
  return {
    ok: false,
    manual: true,
    downloadUrl,
    message: '자동 설치를 마치지 못했습니다. 공식 설치 파일로 설치해 주세요.',
  };
}

/**
 * 로그인을 마쳤을 때, "앱 실행 시 터널 자동 시작"이 켜져 있고 터널이 꺼져 있으면
 * 다시 실행하지 않아도 그 자리에서 연결합니다 (v0.2.6).
 * (부팅 대기는 로그인 시작과 함께 멈추므로, 로그인 뒤에 한 번 더 불러 줍니다)
 */
function autoStartTunnelAfterLogin(): void {
  if (config?.autoStartTunnel !== true) return;
  if (!bridge?.isRunning || activeTunnelRunning()) return;
  tailscaleBootTask = null;
  void autoStartTunnelOnLaunch();
}

/**
 * `tailscale up` 으로 로그인 — 출력에서 로그인 주소를 찾으면 브라우저를 바로 열고,
 * status 가 Running 이 될 때까지 상태를 다시 읽습니다. IPC 는 바로 돌아갑니다.
 */
async function loginTailscale(): Promise<TailscaleSetupResult> {
  const downloadUrl = tailscaleDownloadUrl(process.platform);
  const found = findTailscale();
  if (!found.found || !found.path) {
    tailscaleState = {
      ...tailscaleState,
      installed: false,
      loggedIn: false,
      busy: undefined,
      detail: undefined,
      progress: undefined,
      checkedAt: Date.now(),
      error: 'Tailscale이 설치되어 있지 않습니다. "Tailscale 설치"를 먼저 눌러 주세요.',
    };
    pushTailscaleState(true);
    return { ok: false, manual: true, downloadUrl, message: 'Tailscale을 먼저 설치해 주세요.' };
  }
  if (tailscaleSetup.running || tailscaleLoginTask) {
    return {
      ok: false,
      message: 'Tailscale 로그인이 이미 진행 중입니다. 브라우저에서 로그인을 마쳐 주세요.',
      authUrl: tailscaleState.authUrl,
    };
  }

  const current = await readTailscaleStatus(found.path);
  if (current.loggedIn) {
    tailscaleState = {
      ...current,
      busy: undefined,
      detail: undefined,
      progress: undefined,
      authUrl: undefined,
      authKind: undefined,
    };
    pushTailscaleState(true);
    return {
      ok: true,
      message: `이미 Tailscale에 로그인되어 있습니다${current.publicUrl ? ` — ${current.publicUrl}` : ''}.`,
    };
  }

  tailscaleState = {
    ...tailscaleState,
    installed: true,
    path: found.path,
    loggedIn: false,
    backendState: current.backendState,
    checkedAt: Date.now(),
    busy: 'login',
    progress: undefined,
    detail: 'tailscale up 실행 중… 로그인 주소를 기다리는 중입니다.',
    authUrl: undefined,
    authKind: undefined,
    error: undefined,
  };
  pushTailscaleState(true);
  tailscaleLoginTask = runTailscaleLogin(found.path).finally(() => {
    tailscaleLoginTask = null;
  });
  return { ok: true, message: 'Tailscale 로그인을 시작했습니다. 잠시 후 열리는 브라우저에서 로그인해 주세요.' };
}

async function runTailscaleLogin(binPath: string): Promise<void> {
  let authUrl = '';
  let loginEnded = false;
  const login = tailscaleSetup.login(binPath, {
    timeoutMs: 5 * 60_000,
    onLine: (line) => {
      if (extractTailscaleAuthUrl(line)) return; // onAuthUrl 에서 처리
      if (!authUrl) patchTailscaleState({ detail: line.slice(0, 200) });
    },
    onAuthUrl: (url) => {
      if (url === authUrl) return;
      authUrl = url;
      patchTailscaleState(
        { authUrl: url, authKind: 'login', detail: '브라우저에서 Tailscale 로그인을 마쳐 주세요.' },
        { force: true },
      );
      void shell.openExternal(url).catch((error) => console.error('tailscale login url open failed', error));
    },
  });

  const polling = waitForTailscaleRunning({
    binPath,
    readStatus: readTailscaleStatus,
    timeoutMs: 5 * 60_000,
    intervalMs: 2_000,
    shouldStop: () => loginEnded,
    onTick: (state) => {
      if (state.loggedIn) return;
      patchTailscaleState({
        installed: true,
        path: binPath,
        loggedIn: false,
        backendState: state.backendState,
        detail: authUrl ? '브라우저에서 로그인을 마치면 자동으로 확인됩니다…' : 'Tailscale 상태를 확인하는 중…',
      });
    },
  });

  // `tailscale up` 은 로그인이 끝나거나 실패하면 종료됩니다. 그때까지 상태를 계속 읽습니다.
  const result = await login;
  loginEnded = true;
  const waited = await polling;
  const status = waited.ok ? waited.state : await readTailscaleStatus(binPath);

  if (status.loggedIn) {
    tailscaleSetup.cancel();
    tailscaleState = {
      ...status,
      busy: undefined,
      detail: 'Tailscale 로그인 완료',
      progress: undefined,
      authUrl: undefined,
      authKind: undefined,
      error: undefined,
      checkedAt: Date.now(),
    };
    pushTailscaleState(true);
    notify('Tailscale 로그인 완료', `${status.publicUrl ?? 'tailnet 주소'} 로 Funnel을 열 수 있습니다.`);
    autoStartTunnelAfterLogin();
    return;
  }

  // 방금 로그인했는데 서비스가 올라오는 중일 수 있어 짧게 더 확인합니다.
  if (result.code === 0) {
    const grace = await waitForTailscaleRunning({
      binPath,
      readStatus: readTailscaleStatus,
      timeoutMs: 15_000,
      intervalMs: 1_500,
    });
    if (grace.ok) {
      tailscaleState = {
        ...grace.state,
        busy: undefined,
        detail: 'Tailscale 로그인 완료',
        progress: undefined,
        authUrl: undefined,
        authKind: undefined,
        error: undefined,
        checkedAt: Date.now(),
      };
      pushTailscaleState(true);
      notify('Tailscale 로그인 완료', `${grace.state.publicUrl ?? 'tailnet 주소'} 로 Funnel을 열 수 있습니다.`);
      autoStartTunnelAfterLogin();
      return;
    }
  }

  const detail = lastOutputLine(result.stderr || result.error || '');
  const message = authUrl
    ? `브라우저에서 로그인을 마치지 못했습니다. "Tailscale 로그인"을 다시 눌러 주세요${detail ? ` (${detail})` : '.'}`
    : `Tailscale 로그인을 확인하지 못했습니다.${detail ? ` (${detail})` : ' Tailscale 앱에서 로그인한 뒤 상태 새로고침을 눌러 주세요.'}`;
  tailscaleState = {
    ...tailscaleState,
    busy: undefined,
    detail: undefined,
    progress: undefined,
    loggedIn: false,
    checkedAt: Date.now(),
    error: message,
    authUrl: authUrl || undefined,
    authKind: authUrl ? 'login' : undefined,
  };
  pushTailscaleState(true);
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

function setScreenControl(enabled: boolean): AppState {
  config.screenControlEnabled = enabled;
  bridge.setInputControlEnabled(enabled);
  if (!enabled) inputHooks?.dispose();
  saveConfig();
  pushState();
  return buildState();
}

function registerIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle(IPC.stateGet, () => {
    // 화면이 상태를 읽을 때 너무 오래된 Tailscale 값이면 뒤에서 조용히 다시 읽습니다.
    requestTailscaleRefreshIfStale();
    return buildState();
  });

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
  ipcMain.handle(IPC.tunnelConfigure, (_e, draft: TunnelConfigureRequest) => configureTunnel(draft ?? {}));
  ipcMain.handle(IPC.tunnelAutoStart, (_e, enabled: boolean): Promise<ToggleResult> => setAutoStartTunnel(enabled === true));
  ipcMain.handle(IPC.tailscaleCheck, () => checkTailscale());
  ipcMain.handle(IPC.tailscaleInstall, () => installTailscale());
  ipcMain.handle(IPC.tailscaleLogin, () => loginTailscale());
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

  ipcMain.handle(IPC.screenControlToggle, (_e, enabled: boolean) => setScreenControl(enabled === true));

  ipcMain.handle(IPC.autoLaunchToggle, (_e, enabled: boolean): Promise<ToggleResult> => applyAutoLaunch(enabled === true));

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
        : { label: `터널 시작 (${tunnelModeLabel(config.tunnelMode ?? 'quick')})`, click: () => void startTunnel() },
      {
        label: config.screenCaptureEnabled ? '화면 읽기 끄기' : '화면 읽기 켜기',
        click: () => setScreenCapture(config.screenCaptureEnabled !== true),
      },
      {
        label: config.screenControlEnabled ? '화면 조작 끄기' : '화면 조작 켜기',
        click: () => setScreenControl(config.screenControlEnabled !== true),
      },
      {
        label: autoLaunchInfo.enabled ? `${autoLaunchName()} 끄기` : `${autoLaunchName()} 켜기`,
        click: () => void applyAutoLaunch(!autoLaunchInfo.enabled),
      },
      {
        label: config.autoStartTunnel === true ? '앱 실행 시 터널 자동 시작 끄기' : '앱 실행 시 터널 자동 시작 켜기',
        click: () => void setAutoStartTunnel(config.autoStartTunnel !== true),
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
  if (tray) return;
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.on('click', () => showWindow());
  rebuildTrayMenu();
}

/**
 * 창을 화면 앞으로 가져옵니다.
 *
 * 설치 직후(NSIS runAfterFinish)나 업데이트 후 재실행에서는 창이 다른 창 뒤에
 * 가려지거나 포커스를 받지 못하는 경우가 있어, 잠깐 alwaysOnTop 으로 올린 뒤
 * 되돌리는 방식으로 확실히 보이게 합니다.
 */
function revealWindow(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  if (process.platform === 'win32') {
    try {
      win.setAlwaysOnTop(true);
      win.moveTop();
    } catch {
      /* 창이 막 닫힌 경우 무시 */
    }
    win.focus();
    const timer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.setAlwaysOnTop(false);
        } catch {
          /* ignore */
        }
      }
    }, 700);
    timer.unref?.();
  } else {
    win.focus();
  }
  try {
    app.focus({ steal: true });
  } catch {
    /* macOS 전용 옵션 */
  }
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!app.isReady()) {
      pendingShow = true;
      return;
    }
    createWindow({ show: true });
    return;
  }
  revealWindow();
}

function createWindow(options: { show?: boolean } = {}): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (options.show !== false) revealWindow();
    return;
  }
  const showOnReady = options.show !== false;
  const win = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 900,
    minHeight: 660,
    show: false,
    center: true,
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
  mainWindow = win;

  const reveal = () => {
    if (!showOnReady) return;
    if (win.isDestroyed()) return;
    revealWindow();
  };

  // ready-to-show 로 띄워 흰 화면 깜빡임을 없애되, 렌더러가 늦거나 실패해도
  // 창이 영영 안 뜨는 일이 없게 시간 제한을 둡니다.
  win.once('ready-to-show', reveal);
  if (showOnReady) {
    const fallback = setTimeout(reveal, WINDOW_REVEAL_FALLBACK_MS);
    fallback.unref?.();
    win.once('closed', () => clearTimeout(fallback));
    win.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.error('renderer load failed', code, description, url);
      reveal();
    });
  }

  // 트레이에서 다시 열었을 때도 대기 중인 승인 요청·로그가 최신 상태로 보이게 한다.
  win.on('show', () => {
    win.flashFrame(false);
    requestTailscaleRefreshIfStale();
    pushState();
  });

  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
      notify('PickleLink는 계속 실행 중', '트레이 아이콘을 눌러 다시 열 수 있습니다.');
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (DEV_URL) {
    void win.loadURL(DEV_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

/** 부트스트랩이 어중간하게 실패해도 최소한 창은 뜨게 합니다. */
function ensureWindow(): void {
  if (!app.isReady()) return;
  if (!config) return;
  try {
    registerIpc();
  } catch (error) {
    console.error('ipc register failed', error);
  }
  try {
    createTray();
  } catch (error) {
    console.error('tray create failed', error);
  }
  try {
    createWindow({ show: true });
  } catch (error) {
    console.error('window create failed', error);
  }
}

async function bootstrap(): Promise<void> {
  const launchTarget = resolveLaunchTarget({ platform: process.platform, execPath: process.execPath });
  loginItem =
    process.platform === 'win32'
      ? new WindowsLoginItem(launchTarget, runReg)
      : process.platform === 'darwin'
        ? new MacLoginItem(launchTarget, { home: app.getPath('home') })
        : null;

  inputHooks = createInputHooks({
    displays: async () => displayGeometries(),
    logger: (line) => console.log(line),
  });

  const storedToken = decryptToken(config.tokenSealed);
  const reuse = storedToken && config.tokenHash === hashToken(storedToken) ? storedToken : undefined;

  const cloudflared = findCloudflared({ extraDirs: [path.join(dataDir, 'cloudflared')] });
  tunnelState = { ...tunnelState, cloudflared: { found: cloudflared.found, path: cloudflared.path, source: cloudflared.source } };

  const tailscale = findTailscale();
  // 설치되어 있으면 로그인 상태는 부팅 직후(서비스 기동 포함) watchTailscaleOnBoot 가 읽습니다.
  // 그 전까지는 "확인 중"으로 두어 로그인된 PC 를 미로그인으로 잘못 보여주지 않게 합니다.
  tailscaleState = { installed: tailscale.found, path: tailscale.path, loggedIn: false, checking: tailscale.found };

  bridge = new BridgeServer({
    // v0.2.6: 로컬 API 는 루프백에만 띄웁니다(같은 와이파이에서 터널 없이 들어오는 길 차단).
    host: '127.0.0.1',
    port: config.port,
    roots: config.roots,
    execMode: config.execMode,
    deviceName: config.deviceName,
    version: APP_VERSION,
    token: reuse,
    screenCaptureEnabled: config.screenCaptureEnabled === true,
    screen: screenHooks,
    inputControlEnabled: config.screenControlEnabled === true,
    input: inputHooks,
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

  registerIpc();

  // 창과 트레이는 로컬 서버보다 먼저 띄웁니다. 서버 초기화가 실패해도
  // 사용자가 설정 화면을 볼 수 있어야 합니다(설치 직후 창이 안 뜨던 문제).
  const startHidden = shouldStartHidden(process.argv, config.onboardingCompleted === true);
  createTray();
  createWindow({ show: !startHidden });

  try {
    await bridge.start();
    if (!reuse) {
      persistToken(bridge.currentToken);
    } else {
      config.tokenHash = hashToken(reuse);
    }
    config.port = bridge.port;
    saveConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('bridge start failed', error);
    if (startHidden) revealWindow();
    dialog.showErrorBox('로컬 서버 시작 실패', `PickleLink가 로컬 서버를 열지 못했습니다.\n${message}`);
  }

  try {
    overlay = new DropletOverlay({
      preloadPath: path.join(__dirname, '../preload/overlay.js'),
      devUrl: DEV_URL,
    });
    overlay.create();
  } catch (error) {
    console.error('overlay create failed', error);
  }

  try {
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
  } catch (error) {
    console.error('updater init failed', error);
  }

  try {
    await refreshAutoLaunch();
  } catch (error) {
    console.error('auto launch status failed', error);
  }

  pushState();

  if (pendingShow) {
    pendingShow = false;
    showWindow();
  }

  // 설치되어 있으면 부팅 직후 상태(로그인·Funnel 준비)를 새로고침 없이 자동으로 읽습니다.
  // v0.2.6: PC 를 처음 켠 직후엔 서비스가 늦게 올라오므로, CLI 경로를 찾을 때까지 조금 기다렸다가
  // 최대 몇 분간 상태를 다시 읽습니다.
  void (async () => {
    const found = await findTailscaleForBoot();
    if (found.found && found.path) await ensureTailscaleBootWatch(found.path);
  })();

  // 설정에서 "앱 실행 시 터널 자동 시작"을 켰으면 Tailscale 이 올라오는 대로 바로 터널까지 열어 둡니다.
  // (wait-tailscale 판단이면 위 boot watch 를 공유해, 준비되는 즉시 켜집니다)
  if (config.autoStartTunnel === true) void autoStartTunnelOnLaunch();
}

/**
 * 이미 실행 중인 인스턴스(트레이 상주·업데이트 직후의 이전 프로세스)가 있으면
 * 잠금을 바로 포기하지 않고 잠깐 기다립니다. 설치/업데이트 후 새 프로세스가
 * "잠금 없음"으로 조용히 종료되어 창이 안 뜨던 문제를 막습니다.
 */
async function acquireSingleInstanceLock(): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (app.requestSingleInstanceLock()) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

async function main(): Promise<void> {
  if (!(await acquireSingleInstanceLock())) {
    app.quit();
    return;
  }

  app.on('second-instance', () => showWindow());

  await app.whenReady();
  Menu.setApplicationMenu(null);

  // 설정 파일은 창을 띄우기 전에 반드시 읽어 둡니다(이후 단계가 실패해도 상태를 그릴 수 있게).
  dataDir = app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true });
  config = readConfig(dataDir, app.getPath('home'));
  if (!config.deviceName) {
    config.deviceName = os.hostname().replace(/\.local$/i, '');
  }

  try {
    await bootstrap();
  } catch (error) {
    console.error('bootstrap failed', error);
    ensureWindow();
  }

  app.on('activate', () => showWindow());
}

void main();

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  // 트레이에 상주하므로 창을 닫아도 종료하지 않는다 (macOS 트레이 미지원 시만 종료).
  if (process.platform === 'darwin' && tray === null) app.quit();
});

app.on('will-quit', () => {
  void quickTunnel.stop();
  void namedTunnel.stop();
  void tailscaleTunnel.stop();
  tailscaleSetup.cancel();
  void bridge?.stop();
  inputHooks?.dispose();
  overlay?.destroy();
});
