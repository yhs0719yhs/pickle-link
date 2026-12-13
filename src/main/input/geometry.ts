import { InputError, type CoordinateSpace, type DisplayGeometry, type Point, type PointTarget } from './types.js';

/**
 * 좌표 변환.
 *
 * 화면 캡처는 desktopCapturer 썸네일이라 원본 해상도와 다를 수 있습니다(4K 모니터를
 * maxWidth=1280 으로 받으면 1/3 크기). 피클(AI)은 자기가 본 PNG 픽셀을 그대로 말하므로,
 * 여기서 [PNG 픽셀 → 물리 화면 픽셀] 로 정확히 환산해야 클릭이 어긋나지 않습니다.
 */

export interface PhysicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MAX_SCREENS = 8;

function round(value: number): number {
  return Math.round(value);
}

function scaleOf(display: DisplayGeometry): number {
  const scale = display.scaleFactor;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

export function primaryDisplay(displays: readonly DisplayGeometry[]): DisplayGeometry {
  const primary = displays.find((d) => d.primary);
  if (primary) return primary;
  const first = displays[0];
  if (!first) throw new InputError('no_display', '모니터 정보를 찾지 못했습니다.');
  return first;
}

/** 모니터의 물리 픽셀 영역. 주 모니터의 DIP 원점을 (0,0) 기준으로 삼습니다. */
export function physicalRect(display: DisplayGeometry, primary: DisplayGeometry = display): PhysicalRect {
  const scale = scaleOf(display);
  const originX = round((display.x - primary.x) * scale);
  const originY = round((display.y - primary.y) * scale);
  return {
    x: originX,
    y: originY,
    width: Math.max(1, round(display.width * scale)),
    height: Math.max(1, round(display.height * scale)),
  };
}

function contains(rect: { x: number; y: number; width: number; height: number }, point: Point): boolean {
  return point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height;
}

export function displayForId(displays: readonly DisplayGeometry[], id: string | undefined): DisplayGeometry | null {
  if (!id) return null;
  const wanted = String(id).trim();
  if (!wanted) return null;
  return (
    displays.find((d) => d.id === wanted) ??
    displays.find((d) => d.label === wanted) ??
    displays.find((d) => `display:${d.id}` === wanted) ??
    null
  );
}

/** 점이 속한 모니터를 찾습니다. 없으면 주 모니터. */
export function displayAt(displays: readonly DisplayGeometry[], point: Point, space: CoordinateSpace): DisplayGeometry {
  if (space === 'dip') {
    const found = displays.find((d) => contains(d, point));
    if (found) return found;
    return primaryDisplay(displays);
  }
  if (space === 'screen') {
    const primary = primaryDisplay(displays);
    const found = displays.find((d) => contains(physicalRect(d, primary), point));
    if (found) return found;
    return primary;
  }
  return primaryDisplay(displays);
}

export interface ResolvedPoint {
  x: number;
  y: number;
  display: DisplayGeometry;
  /** 화면 밖 좌표를 모니터 안으로 당겼는지 */
  adjusted: boolean;
}

function clampTo(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function assertFinite(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InputError('bad_request', `${field} 좌표가 숫자가 아닙니다.`);
  }
  if (Math.abs(value) > 100_000) {
    throw new InputError('bad_request', `${field} 좌표가 너무 큽니다.`);
  }
  return value;
}

/**
 * 요청 좌표를 물리 화면 픽셀로 환산합니다.
 *
 * - screen: 이미 물리 픽셀 (그대로)
 * - dip:    Electron 화면 배율을 곱함
 * - image:  PNG 픽셀 → 모니터 물리 픽셀 비율로 환산 (imageWidth/imageHeight 필수)
 */
export function resolvePoint(point: Point, displays: readonly DisplayGeometry[], target: PointTarget = {}): ResolvedPoint {
  if (displays.length === 0) throw new InputError('no_display', '모니터 정보를 찾지 못했습니다.');
  if (displays.length > MAX_SCREENS) throw new InputError('bad_request', '모니터가 너무 많습니다.');

  const x = assertFinite(point.x, 'x');
  const y = assertFinite(point.y, 'y');
  const space: CoordinateSpace =
    target.space ?? (target.imageWidth || target.imageHeight ? 'image' : 'dip');

  if (space === 'screen') {
    const display = displayForId(displays, target.display) ?? displayAt(displays, { x, y }, 'screen');
    const rect = physicalRect(display, primaryDisplay(displays));
    const cx = clampTo(round(x), rect.x, rect.x + rect.width - 1);
    const cy = clampTo(round(y), rect.y, rect.y + rect.height - 1);
    return { x: cx, y: cy, display, adjusted: cx !== round(x) || cy !== round(y) };
  }

  if (space === 'dip') {
    const display = displayForId(displays, target.display) ?? displayAt(displays, { x, y }, 'dip');
    const rect = physicalRect(display, primaryDisplay(displays));
    const localX = (x - display.x) * scaleOf(display);
    const localY = (y - display.y) * scaleOf(display);
    const cx = clampTo(round(rect.x + localX), rect.x, rect.x + rect.width - 1);
    const cy = clampTo(round(rect.y + localY), rect.y, rect.y + rect.height - 1);
    return { x: cx, y: cy, display, adjusted: Math.abs(cx - round(rect.x + localX)) > 1 || Math.abs(cy - round(rect.y + localY)) > 1 };
  }

  // image
  const imageWidth = target.imageWidth;
  const imageHeight = target.imageHeight;
  if (!imageWidth || !imageHeight || !Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)) {
    throw new InputError(
      'bad_request',
      'image 좌표에는 imageWidth·imageHeight(PNG 실제 픽셀 크기)가 필요합니다. /api/screen 응답의 X-PickleLink-Width/Height 를 쓰세요.',
    );
  }
  if (imageWidth <= 0 || imageHeight <= 0) {
    throw new InputError('bad_request', 'imageWidth·imageHeight 는 1 이상이어야 합니다.');
  }
  const display = displayForId(displays, target.display) ?? primaryDisplay(displays);
  const rect = physicalRect(display, primaryDisplay(displays));
  const ratioX = rect.width / imageWidth;
  const ratioY = rect.height / imageHeight;
  const mx = rect.x + round(x * ratioX);
  const my = rect.y + round(y * ratioY);
  const cx = clampTo(mx, rect.x, rect.x + rect.width - 1);
  const cy = clampTo(my, rect.y, rect.y + rect.height - 1);
  return { x: cx, y: cy, display, adjusted: cx !== mx || cy !== my };
}

/** 화면 정보를 사람이 읽기 좋게 (도움말·/api/input/displays 응답용) */
export function describeDisplays(displays: readonly DisplayGeometry[]): Array<{
  id: string;
  label: string;
  primary: boolean;
  scaleFactor: number;
  dip: PhysicalRect;
  physical: PhysicalRect;
}> {
  const primary = displays[0] ? primaryDisplay(displays) : null;
  return displays.map((display) => ({
    id: display.id,
    label: display.label ?? display.id,
    primary: display.primary,
    scaleFactor: scaleOf(display),
    dip: { x: display.x, y: display.y, width: display.width, height: display.height },
    physical: primary ? physicalRect(display, primary) : { x: 0, y: 0, width: display.width, height: display.height },
  }));
}
