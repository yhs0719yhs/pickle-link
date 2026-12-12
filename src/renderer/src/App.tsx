import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, ApprovalRequest, ExecMode, RequestLogEntry } from '../../shared/types';
import type { PickleLinkApi } from '../../preload/index';

/* ------------------------------------------------------------------ */
/* API (실제 앱에서는 preload 브리지, 브라우저 미리보기에서는 목업)      */
/* ------------------------------------------------------------------ */

function createMockApi(): PickleLinkApi {
  const state: AppState = {
    deviceName: 'DESKTOP-HYEONSEO',
    version: '0.1.0',
    platform: 'win32',
    server: {
      running: true,
      port: 4587,
      localUrl: 'http://127.0.0.1:4587',
      token: 'pk_mock_token_for_preview_only_1234567890',
      tokenCreatedAt: Date.now(),
    },
    tunnel: {
      status: 'running',
      url: 'https://pickle-link-demo.trycloudflare.com',
      cloudflared: { found: true, path: 'C:\\Users\\hyeon\\AppData\\Roaming\\PickleLink\\cloudflared\\cloudflared.exe' },
      downloading: false,
    },
    roots: [
      { id: 'r_1', path: 'C:\\Users\\hyeon\\Documents', label: 'Documents' },
      { id: 'r_2', path: 'C:\\Users\\hyeon\\Desktop', label: 'Desktop' },
      { id: 'r_3', path: 'C:\\Users\\hyeon\\projects', label: 'projects' },
    ],
    execMode: 'approve',
    logs: [
      {
        id: '1',
        time: Date.now() - 8_000,
        method: 'GET',
        path: '/api/files/list?path=C%3A%5CUsers%5Chyeon%5CDesktop',
        status: 200,
        ok: true,
        ms: 12,
        summary: '폴더 목록: C:\\Users\\hyeon\\Desktop',
      },
      {
        id: '2',
        time: Date.now() - 21_000,
        method: 'POST',
        path: '/api/files/write',
        status: 201,
        ok: true,
        ms: 31,
        summary: '파일 생성: C:\\Users\\hyeon\\Documents\\todo.md',
      },
      {
        id: '3',
        time: Date.now() - 44_000,
        method: 'GET',
        path: '/api/files/read?path=..%2F..%2F.ssh%2Fid_rsa',
        status: 403,
        ok: false,
        ms: 3,
        summary: '',
      },
    ],
    pendingApprovals: [],
    dataDir: 'C:\\Users\\hyeon\\AppData\\Roaming\\PickleLink',
  };
  return {
    getState: async () => state,
    addRoots: async () => state,
    removeRoot: async () => state,
    setExecMode: async () => state,
    setDeviceName: async () => state,
    startTunnel: async () => ({ ok: true, message: 'mock' }),
    stopTunnel: async () => state,
    installCloudflared: async () => ({ ok: true, message: 'mock' }),
    rotateToken: async () => state,
    killSwitch: async () => state,
    connectionInfo: async () => 'mock',
    copyText: async () => true,
    openExternal: async () => true,
    respondApproval: async () => true,
    quit: async () => true,
    onStateUpdate: () => () => undefined,
    onLog: () => () => undefined,
    onApproval: () => () => undefined,
  };
}

const api: PickleLinkApi = window.picklelink ?? createMockApi();

/* ------------------------------------------------------------------ */
/* 작은 조각들                                                        */
/* ------------------------------------------------------------------ */

function Logo() {
  return (
    <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-mint-400 to-teal-500 shadow-glow">
      <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden>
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

function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`card p-5 ${className}`}>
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

function CopyButton({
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
    <button type="button" className={className} onClick={copy}>
      {children}
      {done ? '복사됨 ✓' : label}
    </button>
  );
}

function StatusPill({ state }: { state: AppState }) {
  const blocked = state.server.token.length === 0;
  const connected = state.tunnel.status === 'running' && !blocked;
  const starting = state.tunnel.status === 'starting';
  if (blocked) {
    return (
      <span className="chip border-rose-500/40 bg-rose-500/10 text-rose-200">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-400" /> 차단됨
      </span>
    );
  }
  if (connected) {
    return (
      <span className="chip border-mint-400/40 bg-mint-400/10 text-mint-300">
        <span className="h-1.5 w-1.5 rounded-full bg-mint-400" /> 피클과 연결됨
      </span>
    );
  }
  if (starting) {
    return (
      <span className="chip border-amber-400/40 bg-amber-400/10 text-amber-200">
        <span className="h-1.5 w-1.5 animate-pulseSoft rounded-full bg-amber-300" /> 터널 여는 중
      </span>
    );
  }
  return (
    <span className="chip border-white/10 bg-white/[0.04] text-slate-300">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" /> 이 PC에서만 대기 중
    </span>
  );
}

function statusColor(status: number): string {
  if (status < 300) return 'text-mint-300 border-mint-400/30 bg-mint-400/10';
  if (status < 400) return 'text-sky-300 border-sky-400/30 bg-sky-400/10';
  if (status < 500) return 'text-amber-200 border-amber-400/30 bg-amber-400/10';
  return 'text-rose-200 border-rose-500/30 bg-rose-500/10';
}

const EXEC_OPTIONS: Array<{ mode: ExecMode; title: string; desc: string; tone: string }> = [
  { mode: 'off', title: '꺼짐', desc: '파일 읽기·쓰기만 허용합니다. 가장 안전합니다.', tone: 'text-mint-300' },
  { mode: 'approve', title: '매번 승인', desc: '명령이 올 때마다 이 창에서 직접 승인해야 실행됩니다.', tone: 'text-amber-200' },
  { mode: 'auto', title: '자동 실행', desc: '허용 폴더 안에서 승인 없이 바로 실행합니다. 주의해서 쓰세요.', tone: 'text-rose-200' },
];

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString('ko-KR', { hour12: false });
}

/* ------------------------------------------------------------------ */
/* 본문                                                               */
/* ------------------------------------------------------------------ */

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [revealToken, setRevealToken] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [deviceDraft, setDeviceDraft] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    let alive = true;
    void api.getState().then((s) => {
      if (alive) {
        setState(s);
        setDeviceDraft(s.deviceName);
      }
    });
    const offState = api.onStateUpdate((s) => {
      setState(s);
      setDeviceDraft((cur) => (cur === '' ? s.deviceName : cur));
    });
    const offLog = api.onLog((entry: RequestLogEntry) => {
      setState((cur) => (cur ? { ...cur, logs: [entry, ...cur.logs].slice(0, 200) } : cur));
    });
    const offApproval = api.onApproval((request: ApprovalRequest) => {
      setState((cur) =>
        cur && !cur.pendingApprovals.some((p) => p.id === request.id)
          ? { ...cur, pendingApprovals: [...cur.pendingApprovals, request] }
          : cur,
      );
      showToast('피클이 명령 실행을 요청했습니다 — 승인해 주세요.');
    });
    return () => {
      alive = false;
      offState();
      offLog();
      offApproval();
    };
  }, [showToast]);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const runAction = useCallback(
    async (key: string, fn: () => Promise<unknown>, success?: string) => {
      setBusy(key);
      try {
        const result = await fn();
        if (result && typeof result === 'object' && 'ok' in result && 'message' in result) {
          const r = result as { ok: boolean; message: string };
          showToast(r.message);
        } else if (success) {
          showToast(success);
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : '작업에 실패했습니다.');
      } finally {
        setBusy(null);
      }
    },
    [showToast],
  );

  const logs = useMemo(() => (state?.logs ?? []).filter((l) => (onlyErrors ? !l.ok : true)).slice(0, 80), [state?.logs, onlyErrors]);

  if (!state) {
    return <div className="grid h-full place-items-center text-sm text-slate-500">PickleLink 불러오는 중…</div>;
  }

  const blocked = state.server.token.length === 0;
  const maskedToken = state.server.token ? `${state.server.token.slice(0, 6)}${'•'.repeat(22)}${state.server.token.slice(-4)}` : '(차단됨)';
  const publicUrl = state.tunnel.status === 'running' ? state.tunnel.url : '';
  const baseUrl = publicUrl || state.server.localUrl;

  const connectionSummary = [
    'PickleLink 연결 정보',
    `기기: ${state.deviceName}`,
    `주소(HTTPS): ${baseUrl}`,
    `토큰: ${state.server.token || '(차단됨)'}`,
    `허용 폴더: ${state.roots.map((r) => r.path).join(', ') || '(없음)'}`,
    `명령 실행: ${EXEC_OPTIONS.find((o) => o.mode === state.execMode)?.title ?? state.execMode}`,
  ].join('\n');

  return (
    <div className="mx-auto flex min-h-full max-w-[1240px] flex-col gap-5 px-7 py-6">
      {/* 헤더 */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Logo />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-extrabold tracking-tight text-white">PickleLink</h1>
              <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-bold text-slate-400">
                v{state.version}
              </span>
            </div>
            <p className="text-xs text-slate-400">피클이 이 PC의 허용된 폴더를 읽고 쓰는 안전한 다리</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill state={state} />
          <CopyButton
            text={connectionSummary}
            label="피클에게 보낼 연결 정보 복사"
            className="btn-primary"
            onDone={() => showToast('복사됨 — 피클 채팅에 붙여넣으면 바로 연결됩니다.')}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="9" y="9" width="11" height="11" rx="2.5" />
              <path d="M6 15V6a2 2 0 0 1 2-2h9" strokeLinecap="round" />
            </svg>
          </CopyButton>
        </div>
      </header>

      <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-[1.55fr_1fr]">
        {/* 왼쪽 */}
        <div className="flex flex-col gap-5">
          <Card
            title="연결"
            subtitle="터널 주소와 토큰을 피클에게 건네면, 피클이 이 PC로 요청을 보냅니다."
            action={<StatusPill state={state} />}
          >
            <div className="space-y-3">
              <div className="rounded-xl border border-white/[0.06] bg-ink-900/70 p-3">
                <div className="mb-1 flex items-center justify-between">
                  <span className="label">공개 주소 (HTTPS)</span>
                  {publicUrl && (
                    <CopyButton text={publicUrl} label="주소 복사" className="text-[11px] font-semibold text-mint-300 hover:text-mint-200" />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <code className={`mono truncate ${publicUrl ? 'text-mint-300' : 'text-slate-500'}`}>
                    {publicUrl || '터널을 시작하면 https://….trycloudflare.com 주소가 생깁니다'}
                  </code>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-ink-900/70 p-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="label">Bearer 토큰</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="text-[11px] font-semibold text-slate-400 hover:text-slate-200"
                      onClick={() => setRevealToken((v) => !v)}
                    >
                      {revealToken ? '가리기' : '보기'}
                    </button>
                    <CopyButton
                      text={state.server.token}
                      label="토큰 복사"
                      className="text-[11px] font-semibold text-slate-400 hover:text-slate-200"
                    />
                    <button
                      type="button"
                      disabled={busy === 'token'}
                      className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 disabled:opacity-40"
                      onClick={() => {
                        if (window.confirm('토큰을 새로 발급하면 기존 연결은 즉시 끊깁니다. 계속할까요?')) {
                          void runAction('token', () => api.rotateToken(), '새 토큰을 발급했습니다. 피클에게 새 연결 정보를 보내세요.');
                        }
                      }}
                    >
                      재발급
                    </button>
                  </div>
                </div>
                <code className={`mono break-all ${blocked ? 'text-rose-300' : revealToken ? 'text-slate-200' : 'text-slate-400'}`}>
                  {revealToken ? state.server.token || '(차단됨)' : maskedToken}
                </code>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                  토큰은 이 PC에 암호화(Windows DPAPI)되어 저장되고, 앱은 모든 요청을 실시간으로 기록합니다.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                <span className="chip border-white/10 bg-white/[0.03] text-slate-300">
                  로컬 {state.server.localUrl || '—'}
                </span>
                <span className="chip border-white/10 bg-white/[0.03] text-slate-300">인증 Bearer</span>
                <span className="chip border-white/10 bg-white/[0.03] text-slate-300">CORS 차단</span>
                {blocked && (
                  <button
                    type="button"
                    className="btn-ghost ml-auto !py-1.5 !text-xs"
                    disabled={busy === 'reconnect'}
                    onClick={() => void runAction('reconnect', () => api.rotateToken(), '연결을 다시 만들었습니다.')}
                  >
                    연결 다시 만들기
                  </button>
                )}
              </div>
            </div>
          </Card>

          <Card
            title="허용 폴더"
            subtitle="피클은 여기 등록한 폴더 안에서만 파일을 읽고 쓸 수 있습니다. 밖으로 나가는 경로는 403으로 거부됩니다."
            action={
              <button
                type="button"
                className="btn-ghost !py-1.5 !text-xs"
                disabled={busy === 'roots'}
                onClick={() => void runAction('roots', () => api.addRoots())}
              >
                + 폴더 추가
              </button>
            }
          >
            <ul className="space-y-2">
              {state.roots.length === 0 && (
                <li className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-slate-500">
                  아직 공유한 폴더가 없습니다. “폴더 추가”로 문서·바탕화면·프로젝트 폴더를 골라 주세요.
                </li>
              )}
              {state.roots.map((root) => (
                <li
                  key={root.id}
                  className="group flex items-center gap-3 rounded-xl border border-white/[0.06] bg-ink-900/60 px-3 py-2.5"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-mint-400/10 text-mint-300">
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <path d="M3 7.5A2 2 0 0 1 5 5.5h4l2 2.5h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    </svg>
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[12.5px] text-slate-200">{root.path}</div>
                    <div className="text-[10.5px] uppercase tracking-wider text-slate-500">{root.label}</div>
                  </div>
                  <button
                    type="button"
                    title="공유 해제"
                    className="rounded-lg p-1.5 text-slate-500 opacity-0 transition hover:bg-rose-500/10 hover:text-rose-300 group-hover:opacity-100"
                    onClick={() => void runAction('roots', () => api.removeRoot(root.id), '폴더 공유를 해제했습니다.')}
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="명령 실행" subtitle="기본값은 꺼짐입니다. 켜면 허용 폴더를 작업 폴더로 해서 명령을 실행할 수 있습니다.">
            <div className="grid gap-2 sm:grid-cols-3">
              {EXEC_OPTIONS.map((option) => {
                const active = state.execMode === option.mode;
                return (
                  <button
                    key={option.mode}
                    type="button"
                    onClick={() => void runAction('exec', () => api.setExecMode(option.mode), `명령 실행 모드: ${option.title}`)}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? 'border-mint-400/50 bg-mint-400/[0.07] shadow-[0_0_0_1px_rgba(62,224,165,0.2)_inset]'
                        : 'border-white/[0.07] bg-ink-900/50 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-sm font-bold ${active ? 'text-white' : 'text-slate-300'}`}>{option.title}</span>
                      <span
                        className={`h-3.5 w-3.5 rounded-full border ${
                          active ? 'border-mint-400 bg-mint-400' : 'border-white/25'
                        }`}
                      />
                    </div>
                    <p className={`mt-1.5 text-[11px] leading-relaxed ${active ? option.tone : 'text-slate-500'}`}>{option.desc}</p>
                  </button>
                );
              })}
            </div>
            {state.execMode === 'auto' && (
              <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/[0.07] px-3 py-2 text-[11px] leading-relaxed text-rose-200">
                자동 실행은 피클이 실수로 위험한 명령을 보내면 바로 실행됩니다. 급할 때만 켜고, 평소에는 “매번 승인”을 권장합니다.
              </p>
            )}
          </Card>

          <Card
            title="실시간 요청 로그"
            subtitle="피클이 보낸 모든 요청입니다. 민감 경로 접근 시도는 403으로 남습니다."
            action={
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-0.5">
                <button
                  type="button"
                  onClick={() => setOnlyErrors(false)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${!onlyErrors ? 'bg-white/10 text-white' : 'text-slate-400'}`}
                >
                  전체
                </button>
                <button
                  type="button"
                  onClick={() => setOnlyErrors(true)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${onlyErrors ? 'bg-white/10 text-white' : 'text-slate-400'}`}
                >
                  거부·오류
                </button>
              </div>
            }
          >
            <div className="max-h-[260px] space-y-1 overflow-y-auto pr-1">
              {logs.length === 0 && (
                <p className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-slate-500">
                  아직 요청이 없습니다. 연결 정보를 피클에게 보내면 여기에 표시됩니다.
                </p>
              )}
              {logs.map((log) => (
                <div
                  key={log.id}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px] hover:bg-white/[0.03]"
                >
                  <span className="w-[62px] shrink-0 text-slate-500">{timeLabel(log.time)}</span>
                  <span className="w-[42px] shrink-0 font-mono text-[10px] font-bold text-slate-400">{log.method}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-slate-300" title={log.path}>
                    {log.summary || log.path}
                  </span>
                  <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${statusColor(log.status)}`}>
                    {log.status}
                  </span>
                  <span className="w-[42px] shrink-0 text-right text-slate-500">{log.ms}ms</span>
                </div>
              ))}
            </div>
          </Card>
        </div>

        {/* 오른쪽 */}
        <div className="flex flex-col gap-5">
          <Card
            title="Cloudflare 터널"
            subtitle="공유기 설정 없이 이 PC를 HTTPS 주소로 엽니다. 주소는 터널을 켤 때마다 새로 생깁니다."
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-ink-900/60 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      state.tunnel.status === 'running'
                        ? 'bg-mint-400'
                        : state.tunnel.status === 'starting'
                          ? 'animate-pulseSoft bg-amber-300'
                          : state.tunnel.status === 'error'
                            ? 'bg-rose-400'
                            : 'bg-slate-500'
                    }`}
                  />
                  <span className="text-xs font-semibold text-slate-200">
                    {state.tunnel.status === 'running'
                      ? '터널 연결됨'
                      : state.tunnel.status === 'starting'
                        ? '터널 여는 중…'
                        : state.tunnel.status === 'error'
                          ? '터널 오류'
                          : '터널 꺼짐'}
                  </span>
                </div>
                <span className="text-[10.5px] text-slate-500">
                  {state.tunnel.cloudflared.found ? 'cloudflared 준비됨' : 'cloudflared 없음'}
                </span>
              </div>

              {state.tunnel.status === 'running' && state.tunnel.url && (
                <div className="rounded-xl border border-mint-400/25 bg-mint-400/[0.06] p-3">
                  <div className="label mb-1 text-mint-300/80">공개 주소</div>
                  <code className="mono break-all text-mint-300">{state.tunnel.url}</code>
                </div>
              )}

              {state.tunnel.error && (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/[0.07] px-3 py-2 text-[11px] leading-relaxed text-rose-200">
                  {state.tunnel.error}
                </p>
              )}

              {!state.tunnel.cloudflared.found && (
                <button
                  type="button"
                  className="btn-ghost w-full"
                  disabled={state.tunnel.downloading}
                  onClick={() => void runAction('install', () => api.installCloudflared())}
                >
                  {state.tunnel.downloading
                    ? `cloudflared 내려받는 중… ${state.tunnel.progress ?? 0}%`
                    : 'cloudflared 원클릭 설치 (공식 바이너리)'}
                </button>
              )}

              <div className="flex gap-2">
                {state.tunnel.status === 'running' || state.tunnel.status === 'starting' ? (
                  <button
                    type="button"
                    className="btn-ghost flex-1"
                    disabled={busy === 'tunnel'}
                    onClick={() => void runAction('tunnel', () => api.stopTunnel(), '터널을 멈췄습니다.')}
                  >
                    터널 중지
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary flex-1"
                    disabled={busy === 'tunnel' || state.tunnel.downloading}
                    onClick={() => void runAction('tunnel', () => api.startTunnel())}
                  >
                    {blocked ? '연결 다시 만들기' : '터널 시작'}
                  </button>
                )}
              </div>

              <p className="text-[10.5px] leading-relaxed text-slate-500">
                {state.tunnel.cloudflared.path ? (
                  <span className="break-all opacity-70">바이너리: {state.tunnel.cloudflared.path}</span>
                ) : (
                  '없으면 위 버튼으로 Cloudflare 공식 릴리즈에서 바로 내려받습니다.'
                )}
              </p>
            </div>
          </Card>

          <Card title="보안 경계" subtitle="앱에 내장된 기본 방어선입니다.">
            <ul className="space-y-2 text-[11.5px] leading-relaxed text-slate-300">
              {[
                '허용 폴더 밖 경로·.. 탈출·심볼릭 링크 탈출 차단',
                '256비트 랜덤 토큰, 디스크에는 해시/암호문만 저장',
                '.ssh · .aws · .gnupg · .kube · .docker 차단',
                '브라우저 쿠키·비밀번호(Login Data, Cookies) 차단',
                'Windows · System32 · macOS Keychains 차단',
                '명령 실행 기본 꺼짐 · 3단계 모드 · 긴급 차단',
              ].map((item) => (
                <li key={item} className="flex gap-2">
                  <svg viewBox="0 0 24 24" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-mint-400" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <path d="M4 12.5l5 5L20 6.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="긴급 차단" subtitle="이 PC가 낯선 요청을 받는다고 느껴지면 즉시 끊으세요.">
            <button
              type="button"
              className="btn-danger w-full !py-2.5"
              disabled={busy === 'kill'}
              onClick={() => {
                if (window.confirm('지금 바로 터널을 끄고 토큰을 무효화합니다. 계속할까요?')) {
                  void runAction('kill', () => api.killSwitch(), '차단했습니다. 터널 종료 + 토큰 무효화 완료.');
                }
              }}
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z" strokeLinejoin="round" />
                <path d="M9 12h6" strokeLinecap="round" />
              </svg>
              긴급 차단 실행
            </button>
            <p className="mt-2 text-[10.5px] leading-relaxed text-slate-500">
              터널을 즉시 종료하고 토큰을 폐기합니다. 이후 “연결 다시 만들기”로 새 토큰을 발급합니다.
            </p>
          </Card>

          <Card title="사용 순서">
            <ol className="space-y-2 text-[11.5px] leading-relaxed text-slate-300">
              {[
                '허용 폴더에 피클이 다룰 폴더(문서·프로젝트)를 추가',
                '명령 실행은 “매번 승인”부터 시작',
                '터널 시작 → HTTPS 주소 확인',
                '“피클에게 보낼 연결 정보 복사” → 피클 채팅에 붙여넣기',
                '끝나면 터널 중지 또는 긴급 차단',
              ].map((step, i) => (
                <li key={step} className="flex gap-2.5">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white/[0.06] text-[10px] font-bold text-mint-300">
                    {i + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[10.5px] text-slate-600">
        <span className="break-all">데이터 폴더: {state.dataDir}</span>
        <span>
          기기 이름{' '}
          <input
            className="ml-1 w-44 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[11px] text-slate-300 outline-none focus:border-mint-400/50"
            value={deviceDraft}
            onChange={(e) => setDeviceDraft(e.target.value.slice(0, 64))}
            onBlur={() => {
              if (deviceDraft.trim() && deviceDraft !== state.deviceName) {
                void runAction('device', () => api.setDeviceName(deviceDraft.trim()), '기기 이름을 저장했습니다.');
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </span>
      </footer>

      {/* 승인 요청 모달 */}
      {state.pendingApprovals.map((approval) => (
        <div key={approval.id} className="fixed inset-0 z-50 grid place-items-center bg-ink-950/80 p-6 backdrop-blur-sm">
          <div className="card w-full max-w-lg p-6">
            <div className="mb-2 flex items-center gap-2">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-amber-400/15 text-amber-300">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 9v4M12 17h.01" strokeLinecap="round" />
                  <path d="M10.3 3.9L2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z" strokeLinejoin="round" />
                </svg>
              </span>
              <h3 className="text-base font-bold text-white">피클이 명령 실행을 요청했습니다</h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              아래 명령을 이 PC에서 실행할까요? 내용을 확인하고 직접 결정하세요.
            </p>
            <pre className="mono mt-3 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-white/10 bg-ink-950 p-3 text-[12px] text-slate-200">
              {approval.command}
            </pre>
            <p className="mono mt-2 break-all text-[10.5px] text-slate-500">cwd: {approval.cwd}</p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                className="btn-ghost flex-1"
                onClick={() => void runAction('approval', () => api.respondApproval(approval.id, false), '명령을 거부했습니다.')}
              >
                거부
              </button>
              <button
                type="button"
                className="btn-primary flex-1"
                onClick={() => void runAction('approval', () => api.respondApproval(approval.id, true), '명령을 승인했습니다.')}
              >
                승인하고 실행
              </button>
            </div>
          </div>
        </div>
      ))}

      {/* 토스트 */}
      {toast && (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-mint-400/30 bg-ink-800/95 px-4 py-2.5 text-xs font-semibold text-mint-200 shadow-glow">
          {toast}
        </div>
      )}
    </div>
  );
}
