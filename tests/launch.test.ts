import { describe, expect, it } from 'vitest';
import { launchedFromAutostart, shouldStartHidden, wantsVisibleWindow } from '../src/main/launch';

describe('실행 인자 해석', () => {
  it('아이콘 실행(인자 없음)은 항상 창을 띄운다', () => {
    expect(shouldStartHidden([], true)).toBe(false);
    expect(shouldStartHidden(['C:\\Program Files\\PickleLink\\PickleLink.exe'], true)).toBe(false);
  });

  it('자동 시작(--hidden)은 온보딩을 마쳤을 때만 숨긴다', () => {
    expect(shouldStartHidden(['PickleLink.exe', '--hidden'], true)).toBe(true);
    expect(shouldStartHidden(['PickleLink.exe', '--hidden'], false)).toBe(false);
    expect(shouldStartHidden(['PickleLink.exe', '--autostart'], true)).toBe(true);
  });

  it('--show / --visible 는 숨김 인자보다 우선한다 (설치·업데이트 후 재실행)', () => {
    expect(shouldStartHidden(['PickleLink.exe', '--hidden', '--show'], true)).toBe(false);
    expect(shouldStartHidden(['PickleLink.exe', '--visible'], true)).toBe(false);
    expect(wantsVisibleWindow(['--SHOW'])).toBe(true);
  });

  it('설치 관리자가 넘기는 다른 인자와 섞여도 판별한다', () => {
    expect(launchedFromAutostart(['--hidden', '--updated'])).toBe(true);
    expect(launchedFromAutostart(['--hidden=true'])).toBe(true);
    expect(launchedFromAutostart(['--shown'])).toBe(false);
    expect(launchedFromAutostart(['--hiddenly'])).toBe(false);
  });

  it('두 번째 실행·업데이트 재실행은 창을 띄우는 쪽으로 판단한다', () => {
    expect(shouldStartHidden(['PickleLink.exe', '--updated'], true)).toBe(false);
  });
});
