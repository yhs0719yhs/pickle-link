import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OverlayPayload } from '../../shared/types';
import type { OverlayApi } from '../../preload/overlay';
import './overlay.css';

declare global {
  interface Window {
    pickleoverlay?: OverlayApi;
  }
}

const KIND_LABEL: Record<OverlayPayload['kind'], string> = {
  exec: '명령 실행',
  files: '파일 작업',
  screen: '화면 캡처',
  info: '작업 시작',
};

const DROP_MS = 640;
const HOLD_MS = 2_500;
const RISE_MS = 500;

type Phase = 'idle' | 'drop' | 'hold' | 'rise';

export function Overlay() {
  const [payload, setPayload] = useState<OverlayPayload | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const timers = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const id of timers.current) window.clearTimeout(id);
    timers.current = [];
  }, []);

  useEffect(() => {
    const api = window.pickleoverlay;
    if (!api) return;
    api.ready();
    const off = api.onShow((next) => {
      clearTimers();
      setPayload(next);
      setPhase('drop');
      timers.current.push(
        window.setTimeout(() => setPhase('hold'), DROP_MS),
        window.setTimeout(() => setPhase('rise'), DROP_MS + HOLD_MS),
        window.setTimeout(() => {
          setPhase('idle');
          api.done(next.token);
        }, DROP_MS + HOLD_MS + RISE_MS),
      );
    });
    return () => {
      off();
      clearTimers();
    };
  }, [clearTimers]);

  const detail = useMemo(() => (payload?.detail ?? '').trim(), [payload]);

  return (
    <div className="stage">
      <div className={`droplet ${phase === 'idle' ? 'is-idle' : ''} phase-${phase}`}>
        <span className="sheen" aria-hidden />
        <span className="bead" aria-hidden>
          <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden>
            <path
              d="M12 3.2c3.2 3.6 5.2 6.3 5.2 9.1A5.2 5.2 0 0 1 12 17.5a5.2 5.2 0 0 1-5.2-5.2c0-2.8 2-5.5 5.2-9.1z"
              fill="currentColor"
            />
          </svg>
        </span>
        <span className="texts">
          <span className="title">
            <span className="live" aria-hidden />
            백그라운드 작업 시작
          </span>
          <span className="detail">
            <span className="kind">{payload ? KIND_LABEL[payload.kind] : ''}</span>
            {detail ? <span className="mono-line">{detail}</span> : null}
          </span>
        </span>
        <span className="bars" aria-hidden>
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}
