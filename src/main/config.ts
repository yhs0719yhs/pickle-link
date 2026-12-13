import fs from 'node:fs';
import path from 'node:path';
import type { ExecMode, TunnelMode } from '../shared/types.js';

export interface StoredConfig {
  version: 1;
  deviceName: string;
  port: number;
  roots: string[];
  execMode: ExecMode;
  tokenHash?: string;
  tokenSealed?: string;
  /** 앱을 실행할 때 선택된 방식으로 터널까지 자동 시작 */
  autoStartTunnel?: boolean;
  /** v0.2.4 이하의 같은 설정 이름 — 읽을 때 autoStartTunnel 로 옮깁니다 */
  tunnelAutoStart?: boolean;
  /** 선택한 터널 방식 (기본 quick) */
  tunnelMode?: TunnelMode;
  /** Cloudflare Named Tunnel 고정 주소 (https://...) */
  tunnelPublicUrl?: string;
  /** Cloudflare 터널 토큰 — OS 암호화(safeStorage)된 암호문만 저장, 평문 저장 금지 */
  tunnelTokenSealed?: string;
  /** Named Tunnel 에서 --protocol http2 강제 */
  tunnelHttp2?: boolean;
  /** 화면 읽기(/api/screen) 허용 여부 — 기본 꺼짐 */
  screenCaptureEnabled?: boolean;
  /** 원격 마우스·키보드(/api/input/*) 허용 여부 — 기본 꺼짐 */
  screenControlEnabled?: boolean;
  /** 4단계 온보딩을 끝까지 봤는지 */
  onboardingCompleted?: boolean;
  /** Windows 시작 시 자동 실행 */
  autoLaunched?: boolean;
  /** 앱을 시작할 때 새 버전을 자동으로 확인할지 */
  updateAutoCheck?: boolean;
}

export function defaultConfig(homeBase: string): StoredConfig {
  return {
    version: 1,
    deviceName: '',
    port: 4587,
    roots: [path.join(homeBase, 'Documents'), path.join(homeBase, 'Desktop')].filter((p) => fs.existsSync(p)),
    execMode: 'off',
    autoStartTunnel: false,
    tunnelMode: 'quick',
    tunnelPublicUrl: '',
    tunnelHttp2: false,
    screenCaptureEnabled: false,
    screenControlEnabled: false,
    onboardingCompleted: false,
    autoLaunched: false,
    updateAutoCheck: true,
  };
}

export function configPath(dir: string): string {
  return path.join(dir, 'config.json');
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function tunnelMode(value: unknown, fallback: TunnelMode): TunnelMode {
  return value === 'cloudflare-named' || value === 'tailscale-funnel' || value === 'quick' ? value : fallback;
}

export function readConfig(dir: string, homeBase: string): StoredConfig {
  const file = configPath(dir);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StoredConfig>;
    const base = defaultConfig(homeBase);
    return {
      ...base,
      ...raw,
      version: 1,
      roots: Array.isArray(raw.roots) ? raw.roots.filter((r): r is string => typeof r === 'string') : base.roots,
      execMode: raw.execMode === 'approve' || raw.execMode === 'auto' ? raw.execMode : 'off',
      port: typeof raw.port === 'number' && raw.port > 0 && raw.port < 65536 ? raw.port : base.port,
      screenCaptureEnabled: bool(raw.screenCaptureEnabled, base.screenCaptureEnabled ?? false),
      screenControlEnabled: bool(raw.screenControlEnabled, base.screenControlEnabled ?? false),
      onboardingCompleted: bool(raw.onboardingCompleted, base.onboardingCompleted ?? false),
      autoLaunched: bool(raw.autoLaunched, base.autoLaunched ?? false),
      updateAutoCheck: bool(raw.updateAutoCheck, base.updateAutoCheck ?? true),
      autoStartTunnel: bool(raw.autoStartTunnel, bool(raw.tunnelAutoStart, base.autoStartTunnel ?? false)),
      // 구버전 이름은 위에서 옮겼으니 저장 파일에서는 지웁니다.
      tunnelAutoStart: undefined,
      tunnelMode: tunnelMode(raw.tunnelMode, base.tunnelMode ?? 'quick'),
      tunnelPublicUrl: typeof raw.tunnelPublicUrl === 'string' ? raw.tunnelPublicUrl : base.tunnelPublicUrl,
      tunnelTokenSealed: typeof raw.tunnelTokenSealed === 'string' && raw.tunnelTokenSealed ? raw.tunnelTokenSealed : undefined,
      tunnelHttp2: bool(raw.tunnelHttp2, base.tunnelHttp2 ?? false),
    };
  } catch {
    return defaultConfig(homeBase);
  }
}

export function writeConfig(dir: string, config: StoredConfig): void {
  fs.mkdirSync(dir, { recursive: true });
  const file = configPath(dir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
