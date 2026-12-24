import { desktopCapturer, screen } from 'electron';
import type { ScreenCaptureResult, ScreenHooks, ScreenSourceInfo } from './bridge/server.js';
import type { ScreenPreview } from '../shared/types.js';

const DEFAULT_MAX_WIDTH = 1920;
const DEFAULT_MAX_HEIGHT = 1200;
const WINDOW_THUMB_BOX = 2560;

function clamp(value: number | undefined, fallback: number, max = 8192): number {
  if (!value || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.round(value), max);
}

/**
 * Electron desktopCapturer 기반 화면 캡처.
 *
 * - 창을 닫아 트레이에 상주한 상태에서도 메인 프로세스에서 바로 캡처합니다.
 * - 전체 화면(모니터) 또는 `window=<id>` 로 특정 창을 찍습니다.
 * - 잠금 화면(Win+L)·절전 상태에서는 OS가 검은 화면만 주므로, 앱은 그 사실을 숨기지 않고
 *   화면 읽기 도움말에 적어 둡니다.
 */
export function createScreenHooks(): ScreenHooks {
  return {
    async capture({ windowId, displayId, maxWidth, maxHeight }): Promise<ScreenCaptureResult> {
      const width = clamp(maxWidth, DEFAULT_MAX_WIDTH);
      const height = clamp(maxHeight, DEFAULT_MAX_HEIGHT);

      if (windowId) {
        const sources = await desktopCapturer.getSources({
          types: ['window'],
          thumbnailSize: { width: WINDOW_THUMB_BOX, height: WINDOW_THUMB_BOX },
          fetchWindowIcons: false,
        });
        const source = sources.find((s) => s.id === windowId);
        if (!source) throw new Error(`창을 찾을 수 없습니다: ${windowId}`);
        const png = source.thumbnail.toPNG();
        const size = source.thumbnail.getSize();
        return { png, width: size.width, height: size.height, id: source.id, name: source.name || windowId };
      }

      const displays = screen.getAllDisplays();
      const primary = screen.getPrimaryDisplay();
      const wanted =
        displays.find((d) => String(d.id) === displayId) ?? displays.find((d) => d.id === primary.id) ?? displays[0];
      const scale = wanted?.scaleFactor ?? 1;
      const pixelWidth = Math.round((wanted?.size.width ?? width) * scale);
      const pixelHeight = Math.round((wanted?.size.height ?? height) * scale);
      const thumbnailSize = {
        width: Math.min(pixelWidth, width),
        height: Math.min(pixelHeight, height),
      };

      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize, fetchWindowIcons: false });
      if (sources.length === 0) throw new Error('캡처할 모니터를 찾지 못했습니다.');
      const source =
        (wanted ? sources.find((s) => s.display_id === String(wanted.id)) : undefined) ??
        sources.find((s) => s.display_id === String(primary.id)) ??
        sources[0];
      if (!source) throw new Error('화면 소스를 찾지 못했습니다.');
      const png = source.thumbnail.toPNG();
      if (png.byteLength === 0) {
        throw new Error(
          process.platform === 'darwin'
            ? '화면이 비어 있습니다. 시스템 설정 → 개인정보 보호 및 보안 → 화면 기록에서 PickleLink를 허용한 뒤 앱을 다시 켜 주세요.'
            : '화면이 비어 있습니다. PC가 잠금·절전 상태이거나 캡처 권한이 없을 수 있습니다.',
        );
      }
      const size = source.thumbnail.getSize();
      return { png, width: size.width, height: size.height, id: source.id, name: source.name || '화면' };
    },

    async list(): Promise<ScreenSourceInfo[]> {
      const [screens, windows] = await Promise.all([
        desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }),
        desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false }),
      ]);
      return [
        ...screens.map((s) => ({
          id: s.id,
          name: s.name || '화면',
          kind: 'screen' as const,
          displayId: s.display_id || undefined,
        })),
        ...windows
          .filter((s) => s.name.trim().length > 0)
          .map((s) => ({ id: s.id, name: s.name, kind: 'window' as const })),
      ];
    },
  };
}

/** 온보딩·대시보드에서 "화면 읽기가 정말 되는지" 바로 확인할 수 있는 작은 미리보기. */
export async function previewScreen(hooks: ScreenHooks, maxWidth = 720): Promise<ScreenPreview> {
  try {
    const shot = await hooks.capture({ maxWidth, maxHeight: 480 });
    return {
      ok: true,
      width: shot.width,
      height: shot.height,
      pngBase64: shot.png.toString('base64'),
    };
  } catch (error) {
    return { ok: false, width: 0, height: 0, error: error instanceof Error ? error.message : String(error) };
  }
}
