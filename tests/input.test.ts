import { describe, expect, it, vi } from 'vitest';
import { keyToVk, parseKeyChord, parseKeySequence } from '../src/main/input/keys';
import { describeDisplays, physicalRect, resolvePoint } from '../src/main/input/geometry';
import { createInputHooks } from '../src/main/input/index';
import {
  buildBootstrapScript,
  encodePowerShell,
  estimatedDurationMs,
  translateKeyboard,
  translateMouse,
} from '../src/main/input/windows';
import { InputError, type DisplayGeometry } from '../src/main/input/types';
import type { InputHost } from '../src/main/input/windows';

const PRIMARY: DisplayGeometry = { id: '1', label: '기본 모니터', x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1, primary: true };
const SECOND: DisplayGeometry = { id: '2', x: 1920, y: 0, width: 1280, height: 1024, scaleFactor: 1, primary: false };
const SCALED: DisplayGeometry = { id: '3', label: '4K', x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1.5, primary: true };

function fakeHost(): InputHost & { run: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> } {
  return {
    run: vi.fn(async () => undefined),
    dispose: vi.fn(),
  };
}

describe('키 이름 → 가상 키', () => {
  it('글자·숫자·기능키', () => {
    expect(keyToVk('a')).toBe(0x41);
    expect(keyToVk('Z')).toBe(0x5a);
    expect(keyToVk('7')).toBe(0x37);
    expect(keyToVk('enter')).toBe(0x0d);
    expect(keyToVk('Esc')).toBe(0x1b);
    expect(keyToVk('f12')).toBe(0x7b);
    expect(keyToVk('num5')).toBe(0x65);
  });

  it('단축키 조합', () => {
    expect(parseKeyChord('ctrl+s')).toEqual([0x11, 0x53]);
    expect(parseKeyChord('Ctrl+Shift+S')).toEqual([0x11, 0x10, 0x53]);
    expect(parseKeyChord('alt+tab')).toEqual([0x12, 0x09]);
    expect(parseKeyChord('win+r')).toEqual([0x5b, 0x52]);
    expect(parseKeyChord('ctrl++')).toEqual([0x11, 0xbb]);
    expect(parseKeyChord('enter')).toEqual([0x0d]);
  });

  it('여러 키를 한 번에 지정', () => {
    expect(parseKeySequence('enter, tab')).toEqual([[0x0d], [0x09]]);
    expect(parseKeySequence(['ctrl+a', 'backspace'])).toEqual([[0x11, 0x41], [0x08]]);
    expect(parseKeySequence('enter tab')).toEqual([[0x0d], [0x09]]);
  });

  it('잘못된 키는 400(bad_key)으로 거부한다', () => {
    expect(() => keyToVk('hyper')).toThrow(InputError);
    try {
      parseKeyChord('ctrl+nope');
    } catch (error) {
      expect((error as InputError).code).toBe('bad_key');
    }
    expect(() => parseKeySequence('')).toThrow(InputError);
  });
});

describe('좌표 환산', () => {
  it('모니터 물리 영역을 DIP 배치에서 계산한다', () => {
    expect(physicalRect(PRIMARY)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(physicalRect(SECOND, PRIMARY)).toEqual({ x: 1920, y: 0, width: 1280, height: 1024 });
    expect(physicalRect(SCALED)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  });

  it('DIP 좌표는 화면 배율을 곱해 물리 픽셀로 바꾼다', () => {
    expect(resolvePoint({ x: 100, y: 200 }, [PRIMARY], { space: 'dip' })).toMatchObject({ x: 100, y: 200, adjusted: false });
    expect(resolvePoint({ x: 640, y: 360 }, [SCALED], { space: 'dip' })).toMatchObject({ x: 960, y: 540 });
  });

  it('PNG 픽셀 좌표는 캡처 해상도에 맞춰 환산한다 (4K 화면을 1280으로 받은 경우)', () => {
    const point = resolvePoint({ x: 640, y: 360 }, [SCALED], { space: 'image', imageWidth: 1280, imageHeight: 720 });
    expect(point.x).toBe(960);
    expect(point.y).toBe(540);
  });

  it('두 번째 모니터의 PNG 좌표도 올바른 화면으로 간다', () => {
    const point = resolvePoint({ x: 100, y: 50 }, [PRIMARY, SECOND], {
      space: 'image',
      display: '2',
      imageWidth: 1280,
      imageHeight: 1024,
    });
    expect(point.x).toBe(1920 + 100);
    expect(point.y).toBe(50);
    expect(point.display.id).toBe('2');
  });

  it('화면 밖 좌표는 모니터 안으로 당기고 adjusted 로 알린다', () => {
    const point = resolvePoint({ x: 5000, y: 5000 }, [PRIMARY, SECOND], { space: 'image', display: '1', imageWidth: 1920, imageHeight: 1080 });
    expect(point.x).toBe(1919);
    expect(point.y).toBe(1079);
    expect(point.adjusted).toBe(true);
  });

  it('imageWidth 없이 image 좌표를 보내면 안내와 함께 거부한다', () => {
    expect(() => resolvePoint({ x: 10, y: 10 }, [PRIMARY], { space: 'image' })).toThrow(/imageWidth/);
  });

  it('모니터 목록 요약', () => {
    const described = describeDisplays([PRIMARY, SECOND]);
    expect(described).toHaveLength(2);
    expect(described[1]?.physical).toEqual({ x: 1920, y: 0, width: 1280, height: 1024 });
    expect(described[0]?.primary).toBe(true);
  });
});

describe('마우스 동작 → PowerShell 동작', () => {
  it('클릭은 이동 후 왼쪽 버튼 down/up', () => {
    const ops = translateMouse(
      { action: 'click', x: 10, y: 20 },
      { at: { x: 96, y: 54, display: PRIMARY, adjusted: false } },
    );
    expect(ops[0]).toEqual({ op: 'move', x: 96, y: 54, ms: 0 });
    expect(ops.filter((op) => op.op === 'button')).toEqual([
      { op: 'button', button: 'left', down: true },
      { op: 'button', button: 'left', down: false },
    ]);
  });

  it('더블클릭은 두 번 누른다', () => {
    const ops = translateMouse(
      { action: 'doubleClick', x: 10, y: 20, button: 'right' },
      { at: { x: 1, y: 2, display: PRIMARY, adjusted: false } },
    );
    const downs = ops.filter((op) => op.op === 'button' && op.down);
    expect(downs).toHaveLength(2);
    expect(downs[0]).toEqual({ op: 'button', button: 'right', down: true });
  });

  it('드래그는 누른 채로 이동한 뒤 놓는다', () => {
    const ops = translateMouse(
      { action: 'drag', from: { x: 0, y: 0 }, to: { x: 100, y: 100 } },
      {
        from: { x: 10, y: 10, display: PRIMARY, adjusted: false },
        to: { x: 200, y: 200, display: PRIMARY, adjusted: false },
      },
    );
    expect(ops[0]).toEqual({ op: 'move', x: 10, y: 10, ms: 0 });
    expect(ops.findIndex((op) => op.op === 'button' && op.down)).toBeLessThan(
      ops.findIndex((op) => op.op === 'move' && op.x === 200),
    );
    expect(ops[ops.length - 1]).toEqual({ op: 'button', button: 'left', down: false });
    const move = ops.find((op) => op.op === 'move' && op.x === 200);
    expect(move?.op === 'move' ? move.ms : 0).toBeGreaterThanOrEqual(320);
  });

  it('스크롤은 휠 칸 수를 그대로 넘긴다', () => {
    const ops = translateMouse({ action: 'scroll', amount: -3 }, {});
    expect(ops).toEqual([{ op: 'wheel', amount: -3, horizontal: false }]);
    expect(() => translateMouse({ action: 'scroll', amount: 0 }, {})).toThrow(InputError);
  });

  it('이동 동작에 좌표가 없으면 거부한다', () => {
    expect(() => translateMouse({ action: 'move', x: 0, y: 0 }, {})).toThrow(InputError);
  });
});

describe('키보드 동작 → PowerShell 동작', () => {
  it('영문은 유니코드 주입으로 보낸다', () => {
    const ops = translateKeyboard({ action: 'type', text: 'hello' });
    expect(ops).toHaveLength(1);
    const op = ops[0];
    expect(op?.op).toBe('text');
    if (op?.op === 'text') expect(Buffer.from(op.b64, 'base64').toString('utf8')).toBe('hello');
  });

  it('한글은 클립보드 붙여넣기로 보낸다 (IME 없이도 들어가게)', () => {
    const ops = translateKeyboard({ action: 'type', text: '안녕하세요' });
    expect(ops[0]?.op).toBe('paste');
    if (ops[0]?.op === 'paste') expect(Buffer.from(ops[0].b64, 'base64').toString('utf8')).toBe('안녕하세요');
  });

  it('mode 로 방식을 고를 수 있다', () => {
    expect(translateKeyboard({ action: 'type', text: '한글', mode: 'unicode' })[0]?.op).toBe('text');
    expect(translateKeyboard({ action: 'type', text: 'ascii', mode: 'clipboard' })[0]?.op).toBe('paste');
  });

  it('단축키는 수정 키를 누른 채로 본 키를 누르고 역순으로 뗀다', () => {
    const ops = translateKeyboard({ action: 'hotkey', keys: 'ctrl+shift+s' });
    const keys = ops.filter((op) => op.op === 'key');
    expect(keys.map((op) => (op.op === 'key' ? `${op.vk}${op.down ? 'd' : 'u'}` : ''))).toEqual([
      '17d',
      '16d',
      '83d',
      '83u',
      '16u',
      '17u',
    ]);
  });

  it('빈 텍스트·너무 긴 텍스트는 거부한다', () => {
    expect(() => translateKeyboard({ action: 'type', text: '' })).toThrow(InputError);
    expect(() => translateKeyboard({ action: 'type', text: 'x'.repeat(4001) })).toThrow(InputError);
  });
});

describe('PowerShell 입력 도우미 스크립트', () => {
  it('DPI 인식·SendInput 헬퍼가 들어 있고 C# 이 치환된다', () => {
    const script = buildBootstrapScript();
    expect(script).toContain('Add-Type -TypeDefinition $cs');
    expect(script).toContain('public static class PLI');
    expect(script).toContain('SendInput');
    expect(script).toContain('SetProcessDpiAwarenessContext');
    expect(script).not.toContain('__CS_HELPER__');
    // Windows PowerShell 은 CRLF 를 기대합니다 (개행이 \n 만인 줄이 없어야 함).
    expect(script).not.toMatch(/[^\r]\n/);
  });

  it('EncodedCommand 는 UTF-16LE base64', () => {
    const encoded = encodePowerShell('abc');
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe('abc');
  });

  it('예상 소요 시간은 동작이 많을수록 늘어난다', () => {
    expect(estimatedDurationMs([{ op: 'move', x: 0, y: 0, ms: 300 }])).toBeGreaterThan(
      estimatedDurationMs([{ op: 'move', x: 0, y: 0, ms: 0 }]),
    );
  });
});

describe('입력 컨트롤러', () => {
  it('PNG 좌표를 물리 픽셀로 바꿔 실제로 보낸다', async () => {
    const host = fakeHost();
    const hooks = createInputHooks({ platform: 'win32', displays: async () => [SCALED], host });
    const result = await hooks.mouse({ action: 'click', x: 640, y: 360, imageWidth: 1280, imageHeight: 720 });
    expect(result).toMatchObject({ ok: true, action: 'click', x: 960, y: 540, display: '3' });
    expect(host.run).toHaveBeenCalledTimes(1);
    const ops = host.run.mock.calls[0]?.[0] as Array<{ op: string; x?: number; y?: number }>;
    expect(ops[0]).toMatchObject({ op: 'move', x: 960, y: 540 });
  });

  it('image 좌표인데 imageWidth 가 없으면 400 안내', async () => {
    const host = fakeHost();
    const hooks = createInputHooks({ platform: 'win32', displays: async () => [PRIMARY], host });
    await expect(hooks.mouse({ action: 'click', x: 1, y: 1, space: 'image' })).rejects.toThrow(/imageWidth/);
    // imageWidth 가 없으면 DIP 좌표로 해석해 정상 처리한다.
    const result = await hooks.mouse({ action: 'click', x: 100, y: 200 });
    expect(result).toMatchObject({ x: 100, y: 200 });
    expect(host.run).toHaveBeenCalledTimes(1);
  });

  it('키보드 텍스트는 길이만 결과에 남긴다', async () => {
    const host = fakeHost();
    const hooks = createInputHooks({ platform: 'win32', displays: async () => [PRIMARY], host });
    const result = await hooks.keyboard({ action: 'type', text: '비밀번호123' });
    expect(result.detail).toBe('7자 입력');
    expect(JSON.stringify(result)).not.toContain('비밀번호');
  });

  it('Windows 가 아니면 조작할 수 없다고 알린다', async () => {
    const host = fakeHost();
    const hooks = createInputHooks({ platform: 'linux', displays: async () => [PRIMARY], host });
    expect(hooks.available).toBe(false);
    await expect(hooks.mouse({ action: 'click', x: 1, y: 1 })).rejects.toThrow(/Windows/);
  });
});
