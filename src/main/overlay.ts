import { BrowserWindow, ipcMain, screen } from 'electron';
import path from 'node:path';
import { IPC, type OverlayPayload } from '../shared/types.js';

const WIDTH = 560;
const HEIGHT = 200;
/** 알약이 머무는 시간 (요청서: 약 2.5초) */
export const HOLD_MS = 2_500;
/** 위로 스르륵 올라가는 애니메이션 시간 */
const EXIT_MS = 520;
/** 같은 순간에 여러 요청이 와도 알림이 폭주하지 않게 */
const MIN_INTERVAL_MS = 1_200;

/**
 * 다이나믹 아일랜드식 "물방울 드롭" 백그라운드 알림.
 *
 * 별도의 투명·프레임리스·alwaysOnTop·skipTaskbar·click-through 창을 모니터 상단 중앙에 띄우고,
 * 렌더러가 물방울이 떨어졌다가 다시 올라가는 애니메이션을 그립니다. 창 자체는 마우스를
 * 통과시키므로 사용자가 하던 작업(게임·드래그)을 방해하지 않습니다.
 */
export class DropletOverlay {
  private win: BrowserWindow | null = null;
  private ready = false;
  private queue: OverlayPayload[] = [];
  private hideTimer: NodeJS.Timeout | null = null;
  private lastShownAt = 0;
  private token = 0;
  private listening = false;
  private readonly preloadPath: string;
  private readonly devUrl?: string;
  private readonly holdMs: number;

  constructor(options: { preloadPath: string; devUrl?: string; holdMs?: number }) {
    this.preloadPath = options.preloadPath;
    this.devUrl = options.devUrl;
    this.holdMs = options.holdMs ?? HOLD_MS;
  }

  get window(): BrowserWindow | null {
    return this.win;
  }

  create(): BrowserWindow | null {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      closable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      alwaysOnTop: true,
      title: 'PickleLink 알림',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.win = win;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setFocusable(false);

    this.listen();
    win.webContents.on('did-finish-load', () => {
      this.ready = true;
      this.flush();
    });
    win.on('closed', () => {
      this.win = null;
      this.ready = false;
    });

    if (this.devUrl) void win.loadURL(`${this.devUrl.replace(/\/$/, '')}/overlay.html`);
    else void win.loadFile(path.join(__dirname, '../renderer/overlay.html'));

    return win;
  }

  /** 피클이 백그라운드 작업을 시작했을 때 물방울 알림을 띄웁니다. */
  show(payload: Omit<OverlayPayload, 'token'>): void {
    const now = Date.now();
    if (now - this.lastShownAt < MIN_INTERVAL_MS) return;
    this.lastShownAt = now;
    const win = this.create();
    if (!win) return;
    this.token += 1;
    const full: OverlayPayload = { ...payload, token: this.token };
    if (this.ready) this.deliver(full);
    else this.queue.push(full);
  }

  /** 렌더러가 애니메이션을 끝냈다고 알려오면 창을 숨깁니다. */
  markDone(token?: number): void {
    if (token !== undefined && token !== this.token) return;
    this.hide();
  }

  hide(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide();
  }

  destroy(): void {
    this.hide();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    ipcMain.on(IPC.overlayReady, () => {
      this.ready = true;
      this.flush();
    });
    ipcMain.on(IPC.overlayDone, (_event, token?: number) => this.markDone(typeof token === 'number' ? token : undefined));
  }

  private flush(): void {
    const next = this.queue.shift();
    if (next) this.deliver(next);
  }

  private deliver(payload: OverlayPayload): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const area = display.workArea ?? display.bounds;
    win.setBounds({
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: Math.round(area.y),
      width: WIDTH,
      height: HEIGHT,
    });
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.send(IPC.overlayShow, payload);

    if (this.hideTimer) clearTimeout(this.hideTimer);
    const timer = setTimeout(() => this.hide(), this.holdMs + EXIT_MS + 600);
    timer.unref?.();
    this.hideTimer = timer;
  }
}
