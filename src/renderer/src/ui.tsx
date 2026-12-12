import { useEffect, useRef, useState } from 'react';
import type { AppState, ExecMode } from '../../shared/types';
import { api } from './api';

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <div
      className="grid place-items-center rounded-2xl bg-gradient-to-br from-mint-300 via-mint-400 to-teal-500 shadow-glow"
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 24 24" style={{ width: size * 0.58, height: size * 0.58 }} aria-hidden>
        <path
          d="M7 19V5h6.2a4.4 4.4 0 0 1 0 8.8H10"
          fill="none"
          stroke="#08110d"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="17.4" cy="17.6" r="2.1" fill="#08110d" />
      </svg>
    </div>
  );
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
  accent,
}: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  accent?: 'mint' | 'amber' | 'rose';
}) {
  const accentClass =
    accent === 'amber'
      ? 'border-amber-400/25 bg-amber-400/[0.03]'
      : accent === 'rose'
        ? 'border-rose-500/25 bg-rose-500/[0.03]'
        : accent === 'mint'
          ? 'border-mint-400/25 bg-mint-400/[0.03]'
          : '';
  return (
    <section className={`card p-5 ${accentClass} ${className}`}>
      {(title || action) && (
        <header className="mb-4 flex items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-[15px] font-bold text-white">{title}</h2>}
            {subtitle && <p className="mt-1 text-xs leading-relaxed text-slate-400">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function CopyButton({
  text,
  label = '복사',
  onDone,
  className = 'btn-ghost',
  children,
}: {
  text: string;
  label?: string;
  onDone?: (msg: string) => void;
  className?: string;
  children?: React.ReactNode;
}) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const copy = async () => {
    try {
      await api.copyText(text);
    } catch {
      await navigator.clipboard?.writeText(text).catch(() => undefined);
    }
    setDone(true);
    onDone?.(label);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(false), 1600);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button type="button" className={className} onClick={() => void copy()}>
      {children}
      {done ? (
        <span className="inline-flex items-center gap-1">
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
            <path d="M4 12.5l5 5L20 6.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          복사됨
        </span>
      ) : (
        label
      )}
    </button>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  dot = false,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'mint' | 'amber' | 'rose' | 'sky';
  dot?: boolean;
}) {
  const tones: Record<string, string> = {
    neutral: 'border-white/10 bg-white/[0.04] text-slate-300',
    mint: 'border-mint-400/40 bg-mint-400/10 text-mint-300',
    amber: 'border-amber-400/40 bg-amber-400/10 text-amber-200',
    rose: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
    sky: 'border-sky-400/40 bg-sky-400/10 text-sky-200',
  };
  const dots: Record<string, string> = {
    neutral: 'bg-slate-400',
    mint: 'bg-mint-400',
    amber: 'bg-amber-300',
    rose: 'bg-rose-400',
    sky: 'bg-sky-300',
  };
  return (
    <span className={`chip ${tones[tone]}`}>
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${dots[tone]}`} />}
      {children}
    </span>
  );
}

export function StatusPill({ state }: { state: AppState }) {
  const blocked = state.server.token.length === 0;
  const connected = state.tunnel.status === 'running' && !blocked;
  const starting = state.tunnel.status === 'starting';
  if (blocked) return <Badge tone="rose" dot>차단됨</Badge>;
  if (connected) return <Badge tone="mint" dot>피클과 연결됨</Badge>;
  if (starting) return <Badge tone="amber" dot>터널 여는 중</Badge>;
  return <Badge tone="neutral" dot>이 PC에서만 대기 중</Badge>;
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition disabled:opacity-50 ${
        checked ? 'border-mint-400/40 bg-mint-400/[0.07]' : 'border-white/[0.07] bg-ink-900/60 hover:border-white/20'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className={`block text-[13px] font-bold ${checked ? 'text-white' : 'text-slate-300'}`}>{label}</span>
        {description && <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500">{description}</span>}
      </span>
      <span
        className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
          checked ? 'bg-mint-400' : 'bg-white/15'
        }`}
      >
        <span className={`h-4 w-4 rounded-full bg-ink-950 transition ${checked ? 'translate-x-4' : 'translate-x-0'}`} />
      </span>
    </button>
  );
}

export function ExecPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: ExecMode;
  onChange: (mode: ExecMode) => void;
  disabled?: boolean;
}) {
  const options: Array<{ mode: ExecMode; title: string; desc: string; tone: string }> = [
    { mode: 'off', title: '꺼짐', desc: '파일 읽기·쓰기만 허용합니다.', tone: 'text-mint-300' },
    { mode: 'approve', title: '매번 승인', desc: '명령마다 이 창에서 직접 승인합니다.', tone: 'text-amber-200' },
    { mode: 'auto', title: '자동 실행', desc: '허용 폴더 안에서 바로 실행합니다.', tone: 'text-rose-200' },
  ];
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {options.map((option) => {
        const active = value === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            disabled={disabled}
            onClick={() => onChange(option.mode)}
            className={`rounded-xl border p-3 text-left transition disabled:opacity-50 ${
              active
                ? 'border-mint-400/50 bg-mint-400/[0.07] shadow-[0_0_0_1px_rgba(62,224,165,0.2)_inset]'
                : 'border-white/[0.07] bg-ink-900/50 hover:border-white/20'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className={`text-sm font-bold ${active ? 'text-white' : 'text-slate-300'}`}>{option.title}</span>
              <span className={`h-3.5 w-3.5 rounded-full border ${active ? 'border-mint-400 bg-mint-400' : 'border-white/25'}`} />
            </div>
            <p className={`mt-1.5 text-[11px] leading-relaxed ${active ? option.tone : 'text-slate-500'}`}>{option.desc}</p>
          </button>
        );
      })}
    </div>
  );
}

/** 연결 상태를 감싸는 펄스 링 (연결 중일 때만 살아 움직입니다). */
export function PulseRing({ active, tone = 'mint' }: { active: boolean; tone?: 'mint' | 'amber' | 'rose' }) {
  const ring = tone === 'mint' ? 'border-mint-400/45' : tone === 'amber' ? 'border-amber-300/45' : 'border-rose-400/45';
  return (
    <span className="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden>
      <span
        className={`absolute h-full w-full rounded-full border ${ring} ${active ? 'animate-ping-slow' : 'opacity-20'}`}
        style={{ animationDelay: '0ms' }}
      />
      <span
        className={`absolute h-full w-full rounded-full border ${ring} ${active ? 'animate-ping-slower' : 'opacity-10'}`}
        style={{ animationDelay: '700ms' }}
      />
    </span>
  );
}

export function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString('ko-KR', { hour12: false });
}

export function fmtUptime(seconds: number): string {
  if (!seconds || seconds < 0) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}시간 ${m}분`;
  if (m > 0) return `${m}분 ${s}초`;
  return `${s}초`;
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function statusTone(status: number): string {
  if (status < 300) return 'text-mint-300 border-mint-400/30 bg-mint-400/10';
  if (status < 400) return 'text-sky-300 border-sky-400/30 bg-sky-400/10';
  if (status < 500) return 'text-amber-200 border-amber-400/30 bg-amber-400/10';
  return 'text-rose-200 border-rose-500/30 bg-rose-500/10';
}

export function StepDots({ current, labels }: { current: number; labels: string[] }) {
  return (
    <ol className="flex items-center gap-2">
      {labels.map((label, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={label} className="flex items-center gap-2">
            <span
              className={`grid h-6 w-6 place-items-center rounded-full text-[10.5px] font-bold transition ${
                active
                  ? 'bg-mint-400 text-ink-950 shadow-glow'
                  : done
                    ? 'bg-mint-400/20 text-mint-300'
                    : 'bg-white/[0.05] text-slate-500'
              }`}
            >
              {done ? (
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden>
                  <path d="M4 12.5l5 5L20 6.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                index + 1
              )}
            </span>
            <span className={`text-[11px] font-semibold ${active ? 'text-white' : done ? 'text-slate-300' : 'text-slate-500'}`}>
              {label}
            </span>
            {index < labels.length - 1 && <span className="mx-1 h-px w-6 bg-white/10" />}
          </li>
        );
      })}
    </ol>
  );
}
