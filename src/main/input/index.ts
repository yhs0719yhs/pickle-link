import {
  InputError,
  type DisplayGeometry,
  type InputHooks,
  type InputResult,
  type KeyboardRequest,
  type MouseRequest,
  type Point,
} from './types.js';
import { resolvePoint, type ResolvedPoint } from './geometry.js';
import { estimatedDurationMs, translateKeyboard, translateMouse, PowerShellInputHost, type InputHost, type PrimOp } from './windows.js';

/**
 * 원격 마우스·키보드 컨트롤러.
 *
 * Windows 만 실제로 지원합니다(내장 PowerShell + user32.dll). 다른 OS 에서는
 * available=false 로 두고 503 input_unavailable 을 돌려줍니다.
 */
export interface InputControllerOptions {
  platform?: NodeJS.Platform;
  displays: () => Promise<DisplayGeometry[]>;
  host?: InputHost;
  logger?: (line: string) => void;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function pointOf(x: unknown, y: unknown): Point | undefined {
  const px = numberOrUndefined(x);
  const py = numberOrUndefined(y);
  if (px === undefined || py === undefined) return undefined;
  return { x: px, y: py };
}

export function createInputHooks(options: InputControllerOptions): InputHooks {
  const platform = options.platform ?? process.platform;
  const available = platform === 'win32';
  const host = options.host ?? (available ? new PowerShellInputHost({ logger: options.logger }) : null);

  const run = async (ops: PrimOp[]): Promise<void> => {
    if (!host) throw new InputError('input_unavailable', '이 운영체제에서는 원격 화면 조작을 지원하지 않습니다(Windows만 지원).');
    const timeout = Math.max(6_000, Math.round(estimatedDurationMs(ops) * 2));
    await host.run(ops, timeout);
  };

  return {
    available,

    async displays(): Promise<DisplayGeometry[]> {
      return options.displays();
    },

    async mouse(request: MouseRequest): Promise<InputResult> {
      if (!available) {
        throw new InputError('input_unavailable', '원격 마우스 조작은 Windows에서만 지원합니다.');
      }
      if (!request || typeof request !== 'object') throw new InputError('bad_request', '요청 본문이 필요합니다.');
      const displays = await options.displays();
      const target = {
        space: request.space,
        display: request.display,
        imageWidth: numberOrUndefined(request.imageWidth),
        imageHeight: numberOrUndefined(request.imageHeight),
      };

      let at: ResolvedPoint | undefined;
      let from: ResolvedPoint | undefined;
      let to: ResolvedPoint | undefined;

      let basePoint: Point | undefined;
      if (request.action === 'drag') {
        if (!request.from || !request.to) throw new InputError('bad_request', 'drag 에는 from·to 좌표가 필요합니다.');
        from = resolvePoint(request.from, displays, target);
        to = resolvePoint(request.to, displays, target);
      } else if (request.action === 'scroll') {
        basePoint = pointOf(request.x, request.y);
        if (basePoint) at = resolvePoint(basePoint, displays, target);
      } else {
        basePoint = pointOf((request as { x?: unknown }).x, (request as { y?: unknown }).y);
        if (request.action === 'down' || request.action === 'up') {
          if (basePoint) at = resolvePoint(basePoint, displays, target);
        } else {
          if (!basePoint) throw new InputError('bad_request', `${request.action} 에는 x·y 좌표가 필요합니다.`);
          at = resolvePoint(basePoint, displays, target);
        }
      }

      const ops = translateMouse(request, { at, from, to });
      await run(ops);

      const anchor = at ?? to ?? from;
      return {
        ok: true,
        action: request.action,
        x: anchor?.x,
        y: anchor?.y,
        display: anchor?.display.id,
        adjusted: Boolean(at?.adjusted ?? from?.adjusted ?? to?.adjusted),
      };
    },

    async keyboard(request: KeyboardRequest): Promise<InputResult> {
      if (!available) {
        throw new InputError('input_unavailable', '원격 키보드 조작은 Windows에서만 지원합니다.');
      }
      if (!request || typeof request !== 'object') throw new InputError('bad_request', '요청 본문이 필요합니다.');
      const ops = translateKeyboard(request);
      await run(ops);
      const detail =
        request.action === 'type'
          ? `${String(request.text ?? '').length}자 입력`
          : `${Array.isArray(request.keys) ? request.keys.length : String(request.keys).split(',').length}개 키`;
      return { ok: true, action: request.action, detail };
    },

    dispose(): void {
      host?.dispose();
    },
  };
}
