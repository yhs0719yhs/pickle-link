import { execFile } from 'node:child_process';
import path from 'node:path';

/**
 * Windows "시작 프로그램" 등록.
 *
 * v0.2.1까지는 `app.setLoginItemSettings({ openAtLogin, openAsHidden, args: ['--hidden'] })`
 * 만 호출했습니다. 여기에는 세 가지 문제가 있었습니다.
 *
 *  1. 포터블(.exe) 빌드는 `process.execPath` 가 매번 바뀌는 임시 압축 해제 경로라
 *     등록해도 다음 로그인에서 그 경로가 사라집니다 → 자동 시작이 "안 켜지는" 것처럼 보임.
 *     electron-builder 포터블은 실제 실행 파일 경로를 `PORTABLE_EXECUTABLE_FILE` 로 넘겨 줍니다.
 *  2. `app.getLoginItemSettings()` 를 인자 없이 부르면, `args: ['--hidden']` 로 등록한 항목을
 *     찾지 못해 `openAtLogin` 이 false 로 돌아옵니다 → 토글이 항상 꺼진 것처럼 보임.
 *  3. NSIS 설치 위치가 바뀌거나 레지스트리 값이 지워져도 감지할 방법이 없었습니다.
 *
 * 그래서 여기서는 (a) 실행 파일 경로를 정확히 고르고, (b) `HKCU\...\Run` 값을 직접 읽고 써서
 * 실제 등록 상태를 확인합니다. Electron API 는 보조 수단으로만 씁니다.
 */

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** electron-builder 가 앱 이름으로 쓰는 값과 겹치지 않게 우리가 관리하는 이름 */
export const RUN_VALUE = 'PickleLink';

export interface LaunchTarget {
  path: string;
  args: string[];
}

/** 로그인 시 실행할 파일과 인자를 고릅니다. 포터블이면 배포된 원본 .exe 를 가리킵니다. */
export function resolveLaunchTarget(input: {
  platform?: NodeJS.Platform;
  execPath: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
}): LaunchTarget {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const args = input.args ?? ['--hidden'];
  const portable = (env.PORTABLE_EXECUTABLE_FILE ?? '').trim();
  if (platform === 'win32' && portable) {
    return { path: portable, args };
  }
  return { path: input.execPath, args };
}

/** 레지스트리 Run 값 문자열:  "C:\Program Files\PickleLink\PickleLink.exe" --hidden */
export function formatRunValue(target: LaunchTarget): string {
  const quoted = `"${target.path}"`;
  const rest = target.args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg));
  return [quoted, ...rest].join(' ');
}

/** formatRunValue 의 반대.  지저분한 값도 최대한 복구합니다. */
export function parseRunValue(raw: string | null | undefined): LaunchTarget | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const quoted = /^"([^"]+)"\s*(.*)$/.exec(trimmed);
  if (quoted) {
    const rest = (quoted[2] ?? '').trim();
    return { path: quoted[1] as string, args: rest ? rest.split(/\s+/).filter(Boolean) : [] };
  }
  const firstSpace = trimmed.search(/\s/);
  if (firstSpace < 0) return { path: trimmed, args: [] };
  return {
    path: trimmed.slice(0, firstSpace),
    args: trimmed.slice(firstSpace).trim().split(/\s+/).filter(Boolean),
  };
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const norm = (value: string) =>
    platform === 'win32' ? path.win32.normalize(value).toLowerCase() : path.posix.normalize(value);
  return norm(a) === norm(b);
}

/** `reg query` 출력에서 우리 값만 뽑아냅니다. */
export function parseRegistryQuery(stdout: string, valueName: string = RUN_VALUE): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\S+)\s+(REG_[A-Z_]+)\s+(.*)$/.exec(trimmed);
    if (!match) continue;
    if ((match[1] as string).toLowerCase() !== valueName.toLowerCase()) continue;
    return (match[3] ?? '').trim();
  }
  return null;
}

export type RegistryRunner = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export function runReg(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true, timeout: 8_000 }, (error, stdout, stderr) => {
      const errno = error as NodeJS.ErrnoException | null;
      const raw = errno?.code;
      const code = !errno ? 0 : typeof raw === 'number' ? raw : raw === 'ENOENT' ? 127 : 1;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

export interface LoginItemStatus {
  enabled: boolean;
  /** 사용자에게 보여줄 짧은 설명 (등록 경로·값 포함) */
  detail: string;
  /** 등록된 실행 파일이 지금 실행 중인 파일과 다른지 (업데이트·이전 버전 흔적) */
  stale?: boolean;
  error?: string;
}

/**
 * Windows `HKCU\...\Run` 값을 직접 관리합니다. Electron API 없이도 동작하고,
 * 등록 결과를 레지스트리에서 다시 읽어 확인할 수 있습니다.
 */
export class WindowsLoginItem {
  private readonly target: LaunchTarget;
  private readonly reg: RegistryRunner;

  constructor(target: LaunchTarget, reg: RegistryRunner = runReg) {
    this.target = target;
    this.reg = reg;
  }

  get executable(): string {
    return this.target.path;
  }

  async read(): Promise<LaunchTarget | null> {
    const { code, stdout } = await this.reg(['query', RUN_KEY, '/v', RUN_VALUE]);
    if (code !== 0) return null;
    return parseRunValue(parseRegistryQuery(stdout, RUN_VALUE));
  }

  async status(): Promise<LoginItemStatus> {
    try {
      const current = await this.read();
      if (!current) {
        return { enabled: false, detail: '등록되지 않음' };
      }
      const matches = samePath(current.path, this.target.path, 'win32');
      const hidden = current.args.some((arg) => arg.toLowerCase() === '--hidden');
      const detail = `${current.path}${hidden ? ' (창 숨김)' : ''}`;
      return { enabled: matches && hidden, detail, stale: !matches };
    } catch (error) {
      return { enabled: false, detail: '상태를 확인하지 못했습니다', error: error instanceof Error ? error.message : String(error) };
    }
  }

  async enable(): Promise<LoginItemStatus> {
    const { code, stderr } = await this.reg([
      'add',
      RUN_KEY,
      '/v',
      RUN_VALUE,
      '/t',
      'REG_SZ',
      '/d',
      formatRunValue(this.target),
      '/f',
    ]);
    if (code !== 0) {
      return { enabled: false, detail: '레지스트리 등록에 실패했습니다', error: stderr.trim() || `reg exited ${code}` };
    }
    const status = await this.status();
    return status;
  }

  async disable(): Promise<LoginItemStatus> {
    const result = await this.reg(['delete', RUN_KEY, '/v', RUN_VALUE, '/f']);
    const remaining = await this.read();
    if (remaining) {
      return {
        enabled: true,
        detail: `${remaining.path} (등록 해제 실패)`,
        error: result.stderr.trim() || `reg exited ${result.code}`,
      };
    }
    return { enabled: false, detail: '등록 해제됨' };
  }
}
