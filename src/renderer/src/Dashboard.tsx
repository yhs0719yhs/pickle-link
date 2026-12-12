import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, RequestLogEntry, ScreenPreview } from '../../shared/types';
import { api, connectionPrompt, EXEC_OPTIONS, REPO_RELEASES_URL } from './api';
import {
  Badge,
  Card,
  CopyButton,
  ExecPicker,
  Logo,
  PulseRing,
  StatusPill,
  Toggle,
  fmtBytes,
  fmtUptime,
  statusTone,
  timeLabel,
} from './ui';

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function UpdatePanel({ state, run, busy }: { state: AppState; run: RunAction; busy: string | null }) {
  const update = state.update;
  const label: Record<string, string> = {
    idle: '새 버전을 확인할 수 있습니다.',
    checking: '새 버전을 확인하는 중…',
    'not-available': '지금이 최신 버전입니다.',
    available: `새 버전 v${update.version ?? ''}이 있습니다.`,
    downloading: `내려받는 중… ${update.percent ?? 0}%`,
    downloaded: `v${update.version ?? ''} 준비 완료 — 재시작하면 설치됩니다.`,
    error: '업데이트 확인에 실패했습니다.',
    unsupported: update.note ?? '이 빌드에서는 자동 업데이트를 쓸 수 없습니다.',
  };

  return (
    <Card
      title="버전 · 자동 업데이트"
      subtitle="GitHub 릴리즈를 그대로 따라갑니다. 새 버전이 나오면 여기서 원클릭으로 받습니다."
      action={<Badge tone="neutral">v{state.version}</Badge>}
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-xl border border-white/[0.06] bg-ink-900/60 px-3 py-2.5">
          <span
            className={`h-2 w-2 rounded-full ${
              update.status === 'available' || update.status === 'downloaded'
                ? 'bg-mint-400'
                : update.status === 'error'
                  ? 'bg-rose-400'
                  : update.status === 'checking' || update.status === 'downloading'
                    ? 'animate-pulseSoft bg-amber-300'
                    : 'bg-slate-500'
            }`}
          />
          <span className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-slate-300">{label[update.status] ?? ''}</span>
        </div>

        {update.status === 'downloading' && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-mint-400 transition-all" style={{ width: `${update.percent ?? 0}%` }} />
          </div>
        )}

        {update.error && (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/[0.07] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-rose-200">
            {update.error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {(update.status === 'idle' || update.status === 'not-available' || update.status === 'error') && (
            <button
              type="button"
              className="btn-ghost !py-1.5 !text-[11px]"
              disabled={busy === 'update'}
              onClick={() => void run('update', () => api.checkUpdate(), '업데이트를 확인했습니다.')}
            >
              업데이트 확인
            </button>
          )}
          {update.status === 'available' && (
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[11px]"
              disabled={busy === 'update'}
              onClick={() => void run('update', () => api.downloadUpdate(), '내려받기를 시작했습니다.')}
            >
              v{update.version} 내려받기
            </button>
          )}
          {update.status === 'downloaded' && (
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[11px]"
              disabled={busy === 'update'}
              onClick={() => void run('update', async () => (await api.installUpdate()) || '설치를 시작하지 못했습니다.')}
            >
              재시작하고 설치
            </button>
          )}
          <button
            type="button"
            className="text-[10.5px] font-semibold text-slate-500 hover:text-slate-300"
            onClick={() => void api.openExternal(REPO_RELEASES_URL)}
          >
            릴리즈 페이지 열기
          </button>
          {update.checkedAt && (
            <span className="ml-auto text-[10px] text-slate-600">마지막 확인 {timeLabel(update.checkedAt)}</span>
          )}
        </div>
      </div>
    </Card>
  );
}

type RunAction = (key: string, fn: () => Promise<unknown>, success?: string) => Promise<void>;

export function Dashboard({ state, onToast }: { state: AppState; onToast: (message: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [revealToken, setRevealToken] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [deviceDraft, setDeviceDraft] = useState(state.deviceName);
  const [preview, setPreview] = useState<ScreenPreview | null>(null);
  const deviceRef = useRef(state.deviceName);
  const now = useNow();

  const run: RunAction = useCallback(
    async (key, fn, success) => {
      setBusy(key);
      try {
        const result = await fn();
        if (result && typeof result === 'object' && 'ok' in result && 'message' in result) {
          const r = result as { ok: boolean; message: string };
          onToast(r.message);
        } else if (typeof result === 'string') {
          onToast(result);
        } else if (success) {
          onToast(success);
        }
      } catch (error) {
        onToast(error instanceof Error ? error.message : '작업에 실패했습니다.');
      } finally {
        setBusy(null);
      }
    },
    [onToast],
  );

  useEffect(() => {
    if (deviceRef.current !== state.deviceName) {
      deviceRef.current = state.deviceName;
      setDeviceDraft(state.deviceName);
    }
  }, [state.deviceName]);

  const logs = useMemo(
    () => (state.logs ?? []).filter((l) => (onlyErrors ? !l.ok : true)).slice(0, 60),
    [state.logs, onlyErrors],
  );
  const stats = useMemo(() => {
    const list = state.logs ?? [];
    const denied = list.filter((l) => !l.ok).length;
    const avg = list.length ? Math.round(list.reduce((sum, l) => sum + l.ms, 0) / list.length) : 0;
    return { total: list.length, denied, avg, last: list[0]?.ms ?? 0 };
  }, [state.logs]);

  const blocked = state.server.token.length === 0;
  const publicUrl = state.tunnel.status === 'running' ? state.tunnel.url : '';
  const baseUrl = publicUrl || state.server.localUrl;
  const maskedToken = state.server.token
    ? `${state.server.token.slice(0, 6)}${'•'.repeat(22)}${state.server.token.slice(-4)}`
    : '(차단됨)';
  const uptime = state.server.startedAt ? Math.max(0, Math.round((now - state.server.startedAt) / 1000)) : state.server.uptimeSeconds;
  const prompt = connectionPrompt(state);

  const statusTitle = blocked
    ? '연결이 차단되어 있습니다'
    : publicUrl
      ? '피클과 연결되어 있습니다'
      : state.tunnel.status === 'starting'
        ? '터널을 여는 중입니다'
        : '이 PC 안에서만 대기 중입니다';
  const statusDesc = blocked
    ? '토큰이 폐기되었습니다. “연결 다시 만들기”로 새 토큰을 발급하세요.'
    : publicUrl
      ? `${state.tunnel.protocol ? `QUIC(${state.tunnel.protocol}) · ` : ''}피클이 아래 주소로 요청을 보내면 실시간 타임라인에 기록됩니다.`
      : '주소를 피클에게 전달하려면 터널을 먼저 시작하세요.';

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[1280px] flex-col gap-5 px-6 py-6">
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
              {state.server.persistentShell && (
                <span className="rounded-md border border-mint-400/25 bg-mint-400/[0.08] px-1.5 py-0.5 text-[10px] font-bold text-mint-300">
                  FAST SHELL
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">피클이 이 PC의 허용된 폴더를 읽고 쓰는 안전한 다리</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill state={state} />
          <CopyButton
            text={prompt}
            label="피클에게 보낼 연결 정보 복사"
            className="btn-primary"
            onDone={() => onToast('복사됨 — 피클 채팅에 붙여넣으면 바로 연결됩니다.')}
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="9" y="9" width="11" height="11" rx="2.5" />
              <path d="M6 15V6a2 2 0 0 1 2-2h9" strokeLinecap="round" />
            </svg>
          </CopyButton>
        </div>
      </header>

      <div className="grid flex-1 grid-cols-1 gap-5 lg:grid-cols-[1.5fr_1fr]">
        {/* 왼쪽 */}
        <div className="flex flex-col gap-5">
          {/* 연결 히어로 */}
          <Card className="overflow-hidden">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <div className="relative grid h-28 w-28 shrink-0 place-items-center">
                <PulseRing
                  active={Boolean(publicUrl) && !blocked}
                  tone={blocked ? 'rose' : publicUrl ? 'mint' : 'amber'}
                />
                <div className="absolute inset-3 rounded-full border border-white/[0.06] bg-ink-900/80" />
                <Logo size={52} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className={`text-[19px] font-extrabold tracking-tight ${blocked ? 'text-rose-200' : 'text-white'}`}>
                  {statusTitle}
                </h2>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-400">{statusDesc}</p>
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <Badge tone="neutral">업타임 {fmtUptime(uptime)}</Badge>
                  <Badge tone={state.execMode === 'auto' ? 'rose' : state.execMode === 'approve' ? 'amber' : 'mint'}>
                    명령 {EXEC_OPTIONS.find((o) => o.mode === state.execMode)?.title}
                  </Badge>
                  <Badge tone={state.screenCapture.enabled ? 'sky' : 'neutral'} dot={state.screenCapture.enabled}>
                    화면 읽기 {state.screenCapture.enabled ? '켜짐' : '꺼짐'}
                  </Badge>
                  <Badge tone="neutral">공유 폴더 {state.roots.length}</Badge>
                  <Badge tone={stats.denied > 0 ? 'amber' : 'neutral'}>
                    요청 {stats.total} · 거부 {stats.denied}
                  </Badge>
                  <Badge tone="neutral">평균 {stats.avg || stats.last}ms</Badge>
                </div>
              </div>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-white/[0.06] bg-ink-900/70 p-3">
                <div className="mb-1 flex items-center justify-between">
                  <span className="label">공개 주소 (HTTPS)</span>
                  {publicUrl && (
                    <CopyButton text={publicUrl} label="주소 복사" className="text-[11px] font-semibold text-mint-300 hover:text-mint-200" />
                  )}
                </div>
                <code className={`mono block truncate ${publicUrl ? 'text-mint-300' : 'text-slate-500'}`}>
                  {publicUrl || '터널을 시작하면 https://….trycloudflare.com 주소가 생깁니다'}
                </code>
                <p className="mt-1 text-[10px] text-slate-600">로컬 {state.server.localUrl || '—'}</p>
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
                    <CopyButton text={state.server.token} label="복사" className="text-[11px] font-semibold text-slate-400 hover:text-slate-200" />
                    <button
                      type="button"
                      disabled={busy === 'token'}
                      className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 disabled:opacity-40"
                      onClick={() => {
                        if (window.confirm('토큰을 새로 발급하면 기존 연결은 즉시 끊깁니다. 계속할까요?')) {
                          void run('token', () => api.rotateToken(), '새 토큰을 발급했습니다. 피클에게 새 연결 정보를 보내세요.');
                        }
                      }}
                    >
                      재발급
                    </button>
                  </div>
                </div>
                <code className={`mono block break-all ${blocked ? 'text-rose-300' : revealToken ? 'text-slate-200' : 'text-slate-400'}`}>
                  {revealToken ? state.server.token || '(차단됨)' : maskedToken}
                </code>
                <p className="mt-1 text-[10px] text-slate-600">
                  주소를 알아도 토큰이 없으면 401 · 디스크에는 암호문만 저장
                </p>
              </div>
            </div>

            {blocked && (
              <button
                type="button"
                className="btn-ghost mt-3 w-full !py-2 !text-xs"
                disabled={busy === 'reconnect'}
                onClick={() => void run('reconnect', () => api.rotateToken(), '연결을 다시 만들었습니다.')}
              >
                연결 다시 만들기
              </button>
            )}
          </Card>

          {/* 타임라인 */}
          <Card
            title="실시간 작업 타임라인"
            subtitle="피클이 보낸 모든 요청입니다. 거부된 시도는 붉게 남습니다."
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
            <div className="relative max-h-[280px] overflow-y-auto pr-1">
              {logs.length === 0 && (
                <p className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-slate-500">
                  아직 요청이 없습니다. 연결 정보를 피클에게 보내면 여기에 표시됩니다.
                </p>
              )}
              {logs.length > 0 && <span className="absolute left-[7px] top-2 bottom-2 w-px bg-gradient-to-b from-mint-400/40 via-white/10 to-transparent" />}
              <ul className="space-y-1.5">
                {logs.map((log: RequestLogEntry) => (
                  <li key={log.id} className="relative flex items-start gap-3 rounded-lg py-1 pl-6 pr-1 hover:bg-white/[0.03]">
                    <span
                      className={`absolute left-[3px] top-[11px] h-2.5 w-2.5 rounded-full border-2 border-ink-900 ${
                        log.ok ? 'bg-mint-400' : 'bg-rose-400'
                      }`}
                    />
                    <span className="w-[62px] shrink-0 text-[10.5px] leading-5 text-slate-500">{timeLabel(log.time)}</span>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[9.5px] font-bold ${statusTone(log.status)}`}
                    >
                      {log.status}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11.5px] text-slate-300" title={log.summary || log.path}>
                        {log.summary || log.path}
                      </span>
                      <span className="block truncate font-mono text-[9.5px] text-slate-600" title={log.path}>
                        {log.method} {log.path}
                      </span>
                    </span>
                    <span className="w-[44px] shrink-0 text-right text-[10px] text-slate-500">{log.ms}ms</span>
                  </li>
                ))}
              </ul>
            </div>
          </Card>

          <Card
            title="허용 폴더"
            subtitle="피클은 여기 등록한 폴더 안에서만 파일을 읽고 쓸 수 있습니다. 밖으로 나가는 경로는 403입니다."
            action={
              <button
                type="button"
                className="btn-ghost !py-1.5 !text-xs"
                disabled={busy === 'roots'}
                onClick={() => void run('roots', () => api.addRoots())}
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
                <li key={root.id} className="group flex items-center gap-3 rounded-xl border border-white/[0.06] bg-ink-900/60 px-3 py-2.5">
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
                    onClick={() => void run('roots', () => api.removeRoot(root.id), '폴더 공유를 해제했습니다.')}
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="명령 실행" subtitle="기본값은 꺼짐입니다. 상주 셸 세션에서 실행되어 응답이 빠릅니다.">
            <ExecPicker value={state.execMode} onChange={(mode) => void run('exec', () => api.setExecMode(mode), `명령 실행 모드: ${EXEC_OPTIONS.find((o) => o.mode === mode)?.title}`)} />
            {state.execMode === 'auto' && (
              <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/[0.07] px-3 py-2 text-[11px] leading-relaxed text-rose-200">
                자동 실행은 피클이 실수로 위험한 명령을 보내면 바로 실행됩니다. 급할 때만 켜고, 평소에는 “매번 승인”을 권장합니다.
              </p>
            )}
          </Card>
        </div>

        {/* 오른쪽 */}
        <div className="flex flex-col gap-5">
          <Card
            title="Cloudflare 터널"
            subtitle="공유기 설정 없이 이 PC를 HTTPS 주소로 엽니다. QUIC 우선, 안 되면 자동 폴백."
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
                  {state.tunnel.protocol && (
                    <div className="mt-1 flex items-center gap-1.5 text-[10px] text-mint-300/70">
                      <span className="h-1 w-1 rounded-full bg-mint-400" /> 프로토콜 {state.tunnel.protocol}
                    </div>
                  )}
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
                  className="btn-ghost w-full !text-xs"
                  disabled={state.tunnel.downloading}
                  onClick={() => void run('install', () => api.installCloudflared())}
                >
                  {state.tunnel.downloading ? `cloudflared 내려받는 중… ${state.tunnel.progress ?? 0}%` : 'cloudflared 원클릭 설치 (공식 바이너리)'}
                </button>
              )}

              <div className="flex gap-2">
                {state.tunnel.status === 'running' || state.tunnel.status === 'starting' ? (
                  <button
                    type="button"
                    className="btn-ghost flex-1 !text-xs"
                    disabled={busy === 'tunnel'}
                    onClick={() => void run('tunnel', () => api.stopTunnel(), '터널을 멈췄습니다.')}
                  >
                    터널 중지
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary flex-1 !text-xs"
                    disabled={busy === 'tunnel' || state.tunnel.downloading}
                    onClick={() => void run('tunnel', () => api.startTunnel())}
                  >
                    {blocked ? '연결 다시 만들기' : '터널 시작'}
                  </button>
                )}
              </div>
            </div>
          </Card>

          <Card
            title="화면 읽기"
            subtitle="피클이 지금 떠 있는 창을 직접 보고 판단할 수 있습니다."
            action={<Badge tone={state.screenCapture.enabled ? 'sky' : 'neutral'} dot={state.screenCapture.enabled}>{state.screenCapture.enabled ? '허용' : '꺼짐'}</Badge>}
          >
            <div className="space-y-3">
              <Toggle
                checked={state.screenCapture.enabled}
                disabled={!state.screenCapture.available}
                onChange={(next) => {
                  void run('screen', () => api.setScreenCapture(next), next ? '화면 읽기를 켰습니다.' : '화면 읽기를 껐습니다.');
                  if (next) setPreview(null);
                }}
                label="화면 읽기 허용"
                description="꺼져 있으면 /api/screen 이 403으로 거부됩니다. 잠금(Win+L)·절전 상태에서는 캡처되지 않습니다."
              />
              {state.screenCapture.note && <p className="text-[10.5px] text-slate-500">{state.screenCapture.note}</p>}
              {state.screenCapture.enabled && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost !py-1.5 !text-[11px]"
                    disabled={busy === 'preview'}
                    onClick={() => void run('preview', async () => setPreview(await api.previewScreen()))}
                  >
                    화면 캡처 테스트
                  </button>
                  {preview && !preview.ok && <span className="text-[10.5px] text-rose-300">{preview.error}</span>}
                  {preview?.ok && (
                    <span className="text-[10.5px] text-mint-300">
                      정상 · {preview.width}×{preview.height} · {fmtBytes(Math.round((preview.pngBase64?.length ?? 0) * 0.75))}
                    </span>
                  )}
                </div>
              )}
              {preview?.ok && preview.pngBase64 && (
                <img
                  src={`data:image/png;base64,${preview.pngBase64}`}
                  alt="화면 캡처 미리보기"
                  className="max-h-48 w-full rounded-lg border border-white/10 object-cover object-top"
                />
              )}
            </div>
          </Card>

          <UpdatePanel state={state} run={run} busy={busy} />

          <Card title="백그라운드 · 시작 설정" subtitle="창을 닫아도 트레이에서 모든 작업이 계속됩니다.">
            <div className="space-y-2">
              <Toggle
                checked={state.autoLaunch}
                onChange={(next) => void run('launch', () => api.setAutoLaunch(next), next ? 'Windows 시작 시 자동 실행을 켰습니다.' : '자동 실행을 껐습니다.')}
                label="Windows 시작 시 자동 실행"
                description="로그인하면 트레이에서 조용히 시작하고 창은 열지 않습니다."
              />
              <div className="flex items-center gap-2 rounded-xl border border-white/[0.06] bg-ink-900/60 px-3 py-2.5">
                <span className="min-w-0 flex-1 text-[11px] text-slate-400">기기 이름</span>
                <input
                  className="w-44 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[11px] text-slate-300 outline-none focus:border-mint-400/50"
                  value={deviceDraft}
                  onChange={(e) => setDeviceDraft(e.target.value.slice(0, 64))}
                  onBlur={() => {
                    const next = deviceDraft.trim();
                    if (next && next !== state.deviceName) void run('device', () => api.setDeviceName(next), '기기 이름을 저장했습니다.');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  }}
                />
              </div>
              <button
                type="button"
                className="btn-ghost w-full !py-1.5 !text-[11px]"
                onClick={() => void run('onboarding', () => api.restartOnboarding())}
              >
                온보딩 처음부터 다시 보기
              </button>
            </div>
          </Card>

          <Card title="보안 경계" subtitle="앱에 내장된 기본 방어선입니다.">
            <ul className="space-y-2 text-[11.5px] leading-relaxed text-slate-300">
              {[
                '허용 폴더 밖 경로·.. 탈출·심볼릭 링크 탈출 차단',
                '256비트 랜덤 토큰, 디스크에는 해시/암호문만 저장',
                '.ssh · .aws · .gnupg · .kube · .docker 차단',
                '브라우저 쿠키·비밀번호(Login Data, Cookies) 차단',
                '화면 읽기는 기본 꺼짐 · 켜고 끄기 토글',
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

          <Card title="긴급 차단" subtitle="낯선 요청이 보이면 즉시 끊으세요." accent="rose">
            <button
              type="button"
              className="btn-danger w-full !py-2.5"
              disabled={busy === 'kill'}
              onClick={() => {
                if (window.confirm('지금 바로 터널을 끄고 토큰을 무효화합니다. 계속할까요?')) {
                  void run('kill', () => api.killSwitch(), '차단했습니다. 터널 종료 + 토큰 무효화 완료.');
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
        </div>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[10.5px] text-slate-600">
        <span className="break-all">데이터 폴더: {state.dataDir}</span>
        <span>주소(기본): {baseUrl || '—'}</span>
      </footer>
    </div>
  );
}
