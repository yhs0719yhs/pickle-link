import { app } from 'electron';
import type { UpdateState } from '../shared/types.js';
import { updateSupport } from './update-policy.js';

type UpdaterModule = typeof import('electron-updater');

function loadUpdater(): UpdaterModule | null {
  try {
    // electron-updater 는 패키징된 앱에서만 의미가 있습니다. 번들에 포함하지 않고
    // (esbuild external) 실제 모듈이 있을 때만 불러와, 개발 실행에서도 앱이 죽지 않게 합니다.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('electron-updater') as UpdaterModule;
  } catch {
    return null;
  }
}

/**
 * GitHub Release 기반 자동 업데이트(electron-updater) 관리.
 *
 * - 설치판(NSIS): 새 버전을 감지하면 대시보드에 "새 버전 vX.Y.Z" 카드가 뜨고,
 *   원클릭으로 내려받아 재시작하며 설치합니다.
 * - 포터블 실행판: 스스로 설치할 수 없으므로 확인만 하고 새 설치판 링크를 안내합니다.
 * - macOS 미서명 빌드·개발 빌드: 자동 업데이트 없이 안내만 보여줍니다(앱이 죽지 않게).
 *   지원 여부 판단은 update-policy.ts 의 updateSupport 로 뺐습니다.
 */
export class UpdateController {
  private state: UpdateState;
  private listener: (state: UpdateState) => void;
  private updater: UpdaterModule['autoUpdater'] | null = null;
  private ready = false;
  private autoCheck: boolean;

  constructor(onState: (state: UpdateState) => void, options: { autoCheck?: boolean } = {}) {
    this.listener = onState;
    this.autoCheck = options.autoCheck !== false;
    this.state = { status: 'idle', currentVersion: app.getVersion() };
  }

  get snapshot(): UpdateState {
    return { ...this.state };
  }

  /** 앱 시작 후 한 번 호출. 자동 확인이 켜져 있으면 잠시 뒤 첫 확인을 합니다. */
  init(): void {
    const portable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
    const support = updateSupport({ platform: process.platform, isPackaged: app.isPackaged, portable });
    if (!support.supported) {
      this.set({ status: 'unsupported', note: support.note });
      return;
    }
    const mod = loadUpdater();
    if (!mod) {
      this.set({ status: 'unsupported', note: '업데이트 모듈을 불러오지 못했습니다.' });
      return;
    }

    const autoUpdater = mod.autoUpdater;
    this.updater = autoUpdater;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking' }));
    autoUpdater.on('update-available', (info) => {
      const version = typeof info === 'object' && info && 'version' in info ? String(info.version) : undefined;
      this.set({ status: 'available', version, percent: 0, checkedAt: Date.now(), error: undefined });
    });
    autoUpdater.on('update-not-available', () => {
      this.set({ status: 'not-available', version: undefined, checkedAt: Date.now(), error: undefined, percent: undefined });
    });
    autoUpdater.on('download-progress', (progress) => {
      this.set({
        status: 'downloading',
        percent: Math.max(0, Math.min(100, Math.round(progress.percent ?? 0))),
        transferred: progress.transferred,
        total: progress.total,
      });
    });
    autoUpdater.on('update-downloaded', (info) => {
      const version = typeof info === 'object' && info && 'version' in info ? String(info.version) : this.state.version;
      this.set({ status: 'downloaded', version, percent: 100 });
    });
    autoUpdater.on('error', (error) => {
      const message = error instanceof Error ? error.message : String(error);
      this.set({ status: 'error', error: message.slice(0, 400) });
      console.error('[updater]', message);
    });

    this.ready = true;
    this.set({ status: 'idle', error: undefined, note: undefined });
    if (this.autoCheck) {
      const timer = setTimeout(() => void this.check(), 12_000);
      timer.unref?.();
    }
  }

  async check(): Promise<UpdateState> {
    if (!this.ready || !this.updater) return this.snapshot;
    if (this.state.status === 'checking' || this.state.status === 'downloading') return this.snapshot;
    try {
      this.set({ status: 'checking', error: undefined });
      await this.updater.checkForUpdates();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.set({ status: 'error', error: message.slice(0, 400) });
    }
    return this.snapshot;
  }

  async download(): Promise<UpdateState> {
    if (!this.ready || !this.updater) return this.snapshot;
    try {
      this.set({ status: 'downloading', percent: this.state.percent ?? 0, error: undefined });
      await this.updater.downloadUpdate();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.set({ status: 'error', error: message.slice(0, 400) });
    }
    return this.snapshot;
  }

  install(): boolean {
    if (!this.ready || !this.updater) return false;
    if (this.state.status !== 'downloaded') return false;
    try {
      this.updater.quitAndInstall(false, true);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.set({ status: 'error', error: message.slice(0, 400) });
      return false;
    }
  }

  setAutoCheck(enabled: boolean): void {
    this.autoCheck = enabled;
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch, currentVersion: app.getVersion() };
    this.listener(this.snapshot);
  }
}
