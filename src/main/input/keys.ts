import { InputError } from './types.js';

/**
 * 키 이름 → Windows 가상 키 코드(VK).
 *
 * 예전 브리지에는 키보드 입력이 없었고, 이번에 추가하면서 키 이름 해석을
 * PowerShell이 아니라 TypeScript에서 합니다. Windows 없이 테스트할 수 있고,
 * 오타가 있으면 실행 전에 400으로 거부합니다.
 */

export const VK: Readonly<Record<string, number>> = {
  // 수정 키
  ctrl: 0x11,
  control: 0x11,
  lctrl: 0xa2,
  rctrl: 0xa3,
  alt: 0x12,
  lalt: 0xa4,
  ralt: 0xa5,
  shift: 0x10,
  lshift: 0xa0,
  rshift: 0xa1,
  win: 0x5b,
  meta: 0x5b,
  cmd: 0x5b,
  super: 0x5b,
  lwin: 0x5b,
  rwin: 0x5c,

  // 편집·탐색
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  backspace: 0x08,
  bksp: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  ins: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  capslock: 0x14,
  numlock: 0x90,
  scrolllock: 0x91,
  printscreen: 0x2c,
  prtsc: 0x2c,
  pause: 0x13,
  apps: 0x5d,
  menu: 0x5d,

  // 넘패드
  num0: 0x60,
  num1: 0x61,
  num2: 0x62,
  num3: 0x63,
  num4: 0x64,
  num5: 0x65,
  num6: 0x66,
  num7: 0x67,
  num8: 0x68,
  num9: 0x69,
  multiply: 0x6a,
  add: 0x6b,
  subtract: 0x6d,
  decimal: 0x6e,
  divide: 0x6f,

  // 기호 (US 배열 기준 VK)
  ';': 0xba,
  ':': 0xba,
  '=': 0xbb,
  '+': 0xbb,
  ',': 0xbc,
  '<': 0xbc,
  '-': 0xbd,
  '_': 0xbd,
  '.': 0xbe,
  '>': 0xbe,
  '/': 0xbf,
  '?': 0xbf,
  '`': 0xc0,
  '~': 0xc0,
  '[': 0xdb,
  '{': 0xdb,
  '\\': 0xdc,
  '|': 0xdc,
  ']': 0xdd,
  '}': 0xdd,
  "'": 0xde,
  '"': 0xde,
};

/** 이름 하나를 VK 로. `f1`~`f24`, `a`~`z`, `0`~`9` 도 받습니다. */
export function keyToVk(raw: string): number {
  const name = raw.trim().toLowerCase();
  if (!name) throw new InputError('bad_key', '빈 키 이름이 있습니다.');
  const direct = VK[name];
  if (direct !== undefined) return direct;

  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(name)) return 0x70 + (Number(name.slice(1)) - 1);
  if (/^[a-z]$/.test(name)) return name.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(name)) return 0x30 + Number(name);
  if (/^0x[0-9a-f]{1,4}$/.test(name)) {
    const code = Number.parseInt(name.slice(2), 16);
    if (code > 0 && code <= 0xff) return code;
  }
  throw new InputError('bad_key', `알 수 없는 키 이름입니다: ${raw}`);
}

/**
 * "ctrl+shift+s" → [0x11, 0x10, 0x53] (수정 키 먼저, 실제 키가 마지막)
 * "+" 키 자체는 "ctrl++" 처럼 마지막에 와도 됩니다.
 */
export function parseKeyChord(spec: string): number[] {
  const raw = spec.trim();
  if (!raw) throw new InputError('bad_key', '빈 키 조합이 있습니다.');

  let parts: string[];
  if (raw.endsWith('++')) {
    parts = [...raw.slice(0, -2).split('+'), '+'];
  } else {
    parts = raw.split('+');
  }
  parts = parts.map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length === 0) throw new InputError('bad_key', `키 조합을 해석하지 못했습니다: ${spec}`);
  if (parts.length > 5) throw new InputError('bad_key', `키 조합이 너무 깁니다: ${spec}`);

  const codes = parts.map(keyToVk);
  const main = codes[codes.length - 1];
  if (main === undefined) throw new InputError('bad_key', `키 조합을 해석하지 못했습니다: ${spec}`);
  if (codes.length > 1 && codes.slice(0, -1).includes(main)) {
    throw new InputError('bad_key', `수정 키를 두 번 눌렀습니다: ${spec}`);
  }
  return codes;
}

/**
 * press/hotkey 의 keys 를 조합 목록으로 정규화합니다.
 *
 * - 문자열: `"enter"` 또는 `"enter, tab"` / `"enter tab"` 처럼 공백·쉼표로 여러 개
 * - 배열:   `["enter", "ctrl+c"]`
 */
export function parseKeySequence(input: string | string[] | undefined | null): number[][] {
  if (input === undefined || input === null) throw new InputError('bad_request', 'keys 가 필요합니다.');
  let specs: string[];
  if (Array.isArray(input)) {
    specs = input.map((item) => String(item));
  } else {
    const text = String(input).trim();
    if (!text) throw new InputError('bad_request', 'keys 가 비어 있습니다.');
    specs = text.includes(',') ? text.split(',') : text.split(/\s+/);
  }
  const chords = specs
    .map((spec) => spec.trim())
    .filter((spec) => spec.length > 0)
    .map(parseKeyChord);
  if (chords.length === 0) throw new InputError('bad_request', 'keys 가 비어 있습니다.');
  if (chords.length > 12) throw new InputError('bad_request', '한 번에 누를 수 있는 키가 너무 많습니다(최대 12).');
  return chords;
}

/** 입력 텍스트 제한 (한글 문서 한 페이지 정도) */
export const MAX_TEXT_LENGTH = 4_000;
