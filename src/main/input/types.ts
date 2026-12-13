/**
 * 원격 화면 조작(마우스·키보드) API 타입.
 *
 * 서버(src/main/bridge/server.ts)는 이 훅만 알고, 실제로 입력을 보내는 구현은
 * src/main/input/index.ts 가 Electron 메인 프로세스 쪽에서 제공합니다.
 * 이렇게 나눠 두면 Windows 없이도 좌표 변환·키 매핑·스크립트 생성을 테스트할 수 있습니다.
 */

export type MouseButton = 'left' | 'right' | 'middle';

/** x·y 좌표의 기준 */
export type CoordinateSpace =
  /** 물리 화면 픽셀 (가상 데스크톱 전체 좌표) */
  | 'screen'
  /** Electron 화면 배율(DIP) 좌표 */
  | 'dip'
  /** /api/screen 으로 받은 PNG 픽셀 (imageWidth/imageHeight 와 함께 보냄) */
  | 'image';

export interface Point {
  x: number;
  y: number;
}

export interface DisplayGeometry {
  /** Electron display.id (문자열) */
  id: string;
  label?: string;
  /** DIP 기준 모니터 배치 (Electron display.bounds) */
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  primary: boolean;
}

export interface PointTarget {
  /** 생략하면 이미지 크기가 있으면 'image', 없으면 'dip' */
  space?: CoordinateSpace;
  /** image 좌표를 어느 모니터 기준으로 볼지 (생략 시 주 모니터) */
  display?: string;
  imageWidth?: number;
  imageHeight?: number;
}

export interface MouseBase extends PointTarget {
  button?: MouseButton;
  /** 이동·드래그 애니메이션 길이 (ms) */
  durationMs?: number;
}

export type MouseRequest =
  | ({ action: 'move'; x: number; y: number } & MouseBase)
  | ({ action: 'click'; x: number; y: number } & MouseBase)
  | ({ action: 'doubleClick'; x: number; y: number } & MouseBase)
  | ({ action: 'down'; x?: number; y?: number } & MouseBase)
  | ({ action: 'up'; x?: number; y?: number } & MouseBase)
  | ({ action: 'drag'; from: Point; to: Point } & MouseBase)
  | ({ action: 'scroll'; amount: number; horizontal?: boolean; x?: number; y?: number } & MouseBase);

export type KeyboardRequest =
  | { action: 'type'; text: string; mode?: 'auto' | 'unicode' | 'clipboard'; intervalMs?: number }
  | { action: 'press'; keys: string | string[] }
  | { action: 'hotkey'; keys: string | string[] };

export interface InputResult {
  ok: true;
  action: string;
  /** 실제로 찍은 화면 좌표 (물리 픽셀) */
  x?: number;
  y?: number;
  display?: string;
  detail?: string;
  /** 클램프(화면 밖 좌표 보정) 여부 */
  adjusted?: boolean;
}

export class InputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'InputError';
    this.code = code;
  }
}

export interface InputHooks {
  /** 이 환경에서 원격 입력을 실제로 보낼 수 있는지 (Windows 만 지원) */
  readonly available: boolean;
  displays(): Promise<DisplayGeometry[]>;
  mouse(request: MouseRequest): Promise<InputResult>;
  keyboard(request: KeyboardRequest): Promise<InputResult>;
  dispose(): void;
}
