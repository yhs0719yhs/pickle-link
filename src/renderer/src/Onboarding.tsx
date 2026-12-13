import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, ScreenPreview } from '../../shared/types';
import { api, connectionPrompt, EXEC_OPTIONS, tunnelModeTitle } from './api';
import { TunnelModeFields, TunnelModePicker, TailscaleSetup } from './tunnel-ui';
import { Badge, CopyButton, ExecPicker, Logo, PulseRing, StepDots, Toggle } from './ui';

const STEPS = ['환영', '설치·권한', '연결 전달', '대시보드'];

export function Onboarding({
  state,
  onDone,
  onToast,
}: {
  state: AppState;
  onDone: () => void;
  onToast: (message: string) => void;
}) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<ScreenPreview | null>(null);
  const tunnelAutoTried = useRef(false);

  const prompt = useMemo(() => connectionPrompt(state), [state]);
  const cloudflaredReady = state.tunnel.cloudflared.found;
  const tunnelStatus = state.tunnel.status;
  const tunnelRunning = tunnelStatus === 'running' && Boolean(state.tunnel.url);
  const mode = state.tunnel.mode ?? 'quick';
  const tailscale = state.tunnel.tailscale;
  const tailscaleReady = Boolean(tailscale?.installed && tailscale?.loggedIn);
  /** 이 방식으로 터널을 켤 준비가 됐는지 (필요한 도구·값이 있는지) */
  const modeReady =
    mode === 'quick'
      ? cloudflaredReady
      : mode === 'cloudflare-named'
        ? Boolean(state.tunnel.tokenSaved && state.tunnel.fixedUrl)
        : tailscaleReady;

  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>, success?: string) => {
      setBusy(key);
      try {
        const result = await fn();
        if (result && typeof result === 'object' && 'ok' in result && 'message' in result) {
          const r = result as { ok: boolean; message: string };
          onToast(r.message);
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

  const finish = async () => {
    setBusy('finish');
    try {
      await api.completeOnboarding(true);
      onDone();
    } finally {
      setBusy(null);
    }
  };

  /** 건너뛰기 — 지금 저장된 값(없으면 기본값) 그대로 온보딩을 끝내고 대시보드로 갑니다. */
  const skip = async () => {
    setBusy('skip');
    try {
      await api.completeOnboarding(true);
      onToast('지금 설정 그대로 시작합니다 — 대시보드에서 언제든 바꿀 수 있어요.');
      onDone();
    } finally {
      setBusy(null);
    }
  };

  // 3단계(연결 전달)에 들어오면 cloudflared 가 준비된 경우 터널을 자동으로 켭니다.
  // 고정 터널은 토큰·주소를 저장한 뒤 직접 시작해야 하므로 자동 시작하지 않습니다.
  useEffect(() => {
    if (step !== 2 || mode !== 'quick' || !cloudflaredReady) return;
    if (state.tunnel.status !== 'stopped') return;
    if (tunnelAutoTried.current) return;
    tunnelAutoTried.current = true;
    void run('tunnel', () => api.startTunnel());
  }, [step, mode, cloudflaredReady, state.tunnel.status, run]);

  const tunnelPanel = !modeReady
    ? mode === 'cloudflare-named'
      ? {
          tone: 'border-amber-400/30 bg-amber-400/[0.06]',
          dot: 'bg-amber-300',
          title: '고정 터널 설정이 필요해요',
          detail: '아래에서 Cloudflare 터널 토큰과 고정 주소를 저장하면 터널을 켤 수 있어요.',
        }
      : mode === 'tailscale-funnel'
        ? {
            tone: 'border-amber-400/30 bg-amber-400/[0.06]',
            dot: 'bg-amber-300',
            title: 'Tailscale 준비가 필요해요',
            detail: tailscale?.installed
              ? '아래 "Tailscale 로그인"을 눌러 브라우저에서 인증을 마치면 Funnel을 켤 수 있어요.'
              : '아래 "Tailscale 설치"를 누르면 winget으로 설치합니다(권한 확인 창 1회). 설치 뒤 로그인하면 Funnel을 켤 수 있어요.',
          }
        : {
            tone: 'border-white/10 bg-ink-900/40',
            dot: 'bg-slate-500',
            title: 'cloudflared가 필요해요',
            detail: '이전 단계에서 "원클릭 설치"를 먼저 누르면 터널을 켤 수 있어요.',
          }
    : tunnelRunning
      ? {
          tone: 'border-mint-400/30 bg-mint-400/[0.06]',
          dot: 'bg-mint-400',
          title: mode === 'quick' ? 'HTTPS 주소 준비됨' : '고정 주소로 연결됨',
          detail: `피클은 이 주소로 접속합니다${state.tunnel.protocol ? ` · ${mode === 'tailscale-funnel' ? 'Funnel' : `프로토콜 ${state.tunnel.protocol}`}` : ''}.`,
        }
      : tunnelStatus === 'starting'
        ? {
            tone: 'border-amber-400/30 bg-amber-400/[0.06]',
            dot: 'bg-amber-300 animate-pulse',
            title: '터널 연결 중…',
            detail:
              mode === 'quick'
                ? 'cloudflared가 HTTPS 주소를 만드는 중이에요. 보통 3~10초 걸립니다.'
                : mode === 'cloudflare-named'
                  ? '저장한 토큰으로 고정 터널에 붙는 중이에요. 연결이 확인되면 아래 주소가 활성화됩니다.'
                  : 'Tailscale Funnel을 여는 중이에요.',
          }
        : tunnelStatus === 'error'
          ? {
              tone: 'border-rose-500/30 bg-rose-500/[0.07]',
              dot: 'bg-rose-400',
              title: '터널이 연결되지 않았어요',
              detail: state.tunnel.error ?? '아래 버튼으로 다시 시도해 주세요.',
            }
          : {
              tone: 'border-amber-400/30 bg-amber-400/[0.06]',
              dot: 'bg-amber-300',
              title: '터널 시작 필요',
              detail: `지금 프롬프트에는 PC 안 주소(127.0.0.1)만 담깁니다. ${tunnelModeTitle(mode)}를 켜야 피클이 밖에서 접속할 수 있어요.`,
            };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[900px] flex-col gap-6 px-6 py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Logo size={38} />
          <div>
            <h1 className="text-[17px] font-extrabold tracking-tight text-white">PickleLink</h1>
            <p className="text-[11px] text-slate-400">피클과 이 PC를 잇는 첫 설정</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <StepDots current={step} labels={STEPS} />
          <button
            type="button"
            className="btn-ghost !py-1.5 !text-[11.5px]"
            disabled={busy === 'skip'}
            onClick={() => void skip()}
            title="지금까지 저장된 값(없으면 기본값)으로 시작하고 대시보드로 바로 갑니다"
          >
            건너뛰기
          </button>
        </div>
      </header>

      <div className="card relative overflow-hidden p-0">
        <div className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-mint-400/10 blur-3xl" />

        {step === 0 && (
          <div className="relative flex flex-col items-center gap-5 px-8 py-14 text-center">
            <div className="relative grid h-24 w-24 place-items-center">
              <PulseRing active />
              <Logo size={76} />
            </div>
            <div>
              <h2 className="text-[26px] font-extrabold tracking-tight text-white">환영합니다</h2>
              <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-slate-400">
                PickleLink는 클라우드의 피클이 <span className="text-slate-200">이 PC의 허용된 폴더</span>를 읽고 쓰고,
                필요하면 <span className="text-slate-200">명령을 실행</span>할 수 있게 잇는 안전한 다리입니다.
                <br />
                폴더 밖 경로와 비밀번호 경로는 항상 차단됩니다.
              </p>
            </div>
            <ul className="grid w-full max-w-lg gap-2 text-left">
              {[
                {
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7">
                      <rect x="4.5" y="10" width="15" height="10" rx="2.2" />
                      <path d="M8.2 10V7.6a3.8 3.8 0 0 1 7.6 0V10" strokeLinecap="round" />
                    </svg>
                  ),
                  title: '토큰 하나로만 열리는 로컬 API',
                  desc: '주소를 알아도 토큰이 없으면 아무것도 못 합니다.',
                },
                {
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7">
                      <path d="M13 3.5L5 13.2h5.2L10 20.5l8-9.7h-5.2z" strokeLinejoin="round" />
                    </svg>
                  ),
                  title: '상주 셸 세션으로 빠른 명령 실행',
                  desc: '매 요청마다 프로세스를 새로 띄우지 않습니다.',
                },
                {
                  icon: (
                    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7">
                      <path d="M12 4.5c2.8 3.4 5.2 6.2 5.2 9a5.2 5.2 0 0 1-10.4 0c0-2.8 2.4-5.6 5.2-9z" strokeLinejoin="round" />
                    </svg>
                  ),
                  title: '작업 알림은 물방울로 살짝',
                  desc: '화면 위로 내려왔다가 조용히 사라집니다.',
                },
              ].map((item) => (
                <li key={item.title} className="flex items-start gap-3 rounded-xl border border-white/[0.06] bg-ink-900/60 px-3.5 py-2.5">
                  <span className="mt-0.5 text-mint-300">{item.icon}</span>
                  <span>
                    <span className="block text-[12.5px] font-bold text-slate-200">{item.title}</span>
                    <span className="block text-[11px] text-slate-500">{item.desc}</span>
                  </span>
                </li>
              ))}
            </ul>
            <button type="button" className="btn-primary mt-2 min-w-[180px] !py-2.5" onClick={() => setStep(1)}>
              시작하기
            </button>
          </div>
        )}

        {step === 1 && (
          <div className="relative flex flex-col gap-5 px-7 py-7">
            <div>
              <h2 className="text-[19px] font-extrabold tracking-tight text-white">설치 &amp; 권한</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                터널 도구를 준비하고, 피클이 다뤄도 되는 범위를 정합니다. Cloudflare 방식(빠른·고정)은 cloudflared가 필요하고, Tailscale
                Funnel은 Tailscale만 있으면 됩니다. 나중에 대시보드에서 언제든 바꿀 수 있어요.
              </p>
            </div>

            {/* 1) cloudflared */}
            <div className="rounded-xl border border-white/[0.07] bg-ink-900/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`grid h-8 w-8 place-items-center rounded-lg text-[13px] font-bold ${
                      cloudflaredReady ? 'bg-mint-400/15 text-mint-300' : 'bg-amber-400/15 text-amber-200'
                    }`}
                  >
                    {cloudflaredReady ? '✓' : '!'}
                  </span>
                  <div>
                    <p className="text-[13px] font-bold text-white">cloudflared</p>
                    <p className="text-[11px] text-slate-500">
                      {cloudflaredReady
                        ? '설치되어 있습니다. 빠른·고정 Cloudflare 터널에 바로 쓸 수 있어요.'
                        : '빠른·고정 Cloudflare 터널에 필요합니다. Tailscale Funnel만 쓸 거라면 넘어가도 됩니다.'}
                    </p>
                  </div>
                </div>
                {cloudflaredReady ? (
                  <Badge tone="mint" dot>준비됨</Badge>
                ) : (
                  <button
                    type="button"
                    className="btn-ghost !py-1.5 !text-xs"
                    disabled={state.tunnel.downloading || busy === 'install'}
                    onClick={() => void run('install', () => api.installCloudflared())}
                  >
                    {state.tunnel.downloading ? `내려받는 중… ${state.tunnel.progress ?? 0}%` : '원클릭 설치'}
                  </button>
                )}
              </div>
              {state.tunnel.error && (
                <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/[0.07] px-2.5 py-1.5 text-[11px] text-rose-200">
                  {state.tunnel.error}
                </p>
              )}
            </div>

            {/* 2) Tailscale (Funnel용 · 선택) */}
            <div className="rounded-xl border border-white/[0.07] bg-ink-900/60 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[13px] font-bold text-white">
                    Tailscale Funnel <span className="text-[10.5px] font-semibold text-slate-500">(고정 주소 · 선택)</span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    내 도메인 없이 PC의 tailnet 주소로 443 HTTPS를 열 때 씁니다. 설치와 로그인을 여기서 한 번에 할 수 있어요.
                  </p>
                </div>
                <Badge tone={tailscaleReady ? 'mint' : tailscale?.installed ? 'amber' : 'neutral'} dot={tailscaleReady}>
                  {tailscaleReady ? '로그인됨' : tailscale?.installed ? '설치됨 · 로그인 필요' : '설치 필요'}
                </Badge>
              </div>
              <TailscaleSetup state={state} onToast={onToast} compact />
            </div>

            {/* 3) 권한 */}
            <div className="rounded-xl border border-white/[0.07] bg-ink-900/60 p-4 transition">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-[13px] font-bold text-white">권한 설정</p>
                <span className="text-[10.5px] text-slate-500">지금 설정할 수 있어요</span>
              </div>

              <div className="space-y-3">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="label">허용 폴더</span>
                    <button
                      type="button"
                      className="text-[11px] font-semibold text-mint-300 hover:text-mint-200"
                      disabled={busy === 'roots'}
                      onClick={() => void run('roots', () => api.addRoots())}
                    >
                      + 폴더 추가
                    </button>
                  </div>
                  <ul className="space-y-1.5">
                    {state.roots.length === 0 && (
                      <li className="rounded-lg border border-dashed border-white/10 px-3 py-2 text-[11px] text-slate-500">
                        아직 공유한 폴더가 없습니다. 문서·프로젝트 폴더를 골라 주세요.
                      </li>
                    )}
                    {state.roots.map((root) => (
                      <li key={root.id} className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5">
                        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-slate-300">{root.path}</span>
                        <button
                          type="button"
                          className="text-[10.5px] font-semibold text-slate-500 hover:text-rose-300"
                          onClick={() => void run('roots', () => api.removeRoot(root.id), '폴더 공유를 해제했습니다.')}
                        >
                          해제
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <span className="label mb-1.5 block">명령 실행 모드</span>
                  <ExecPicker value={state.execMode} onChange={(mode) => void run('exec', () => api.setExecMode(mode))} />
                </div>

                <div>
                  <span className="label mb-1.5 block">화면 읽기</span>
                  <Toggle
                    checked={state.screenCapture.enabled}
                    onChange={(next) => {
                      void run('screen', () => api.setScreenCapture(next), next ? '화면 읽기를 켰습니다.' : '화면 읽기를 껐습니다.');
                      if (next) setPreview(null);
                    }}
                    label="피클이 화면을 볼 수 있게 허용"
                    description="메신저·에러 창을 대신 확인할 때만 켜 두세요. 잠금·절전 상태에서는 캡처되지 않습니다."
                  />
                  {state.screenCapture.enabled && (
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        className="btn-ghost !py-1.5 !text-[11px]"
                        disabled={busy === 'preview'}
                        onClick={() => void run('preview', async () => setPreview(await api.previewScreen()))}
                      >
                        화면 캡처 테스트
                      </button>
                      {preview && !preview.ok && <span className="text-[11px] text-rose-300">{preview.error}</span>}
                      {preview?.ok && <span className="text-[11px] text-mint-300">정상 · {preview.width}×{preview.height}</span>}
                    </div>
                  )}
                  {preview?.ok && preview.pngBase64 && (
                    <img
                      src={`data:image/png;base64,${preview.pngBase64}`}
                      alt="화면 캡처 미리보기"
                      className="mt-2 max-h-40 w-full rounded-lg border border-white/10 object-cover object-top"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <button type="button" className="btn-ghost !py-2 !text-xs" onClick={() => setStep(0)}>
                이전
              </button>
              <button type="button" className="btn-primary !py-2 !text-xs" onClick={() => setStep(2)}>
                다음: 연결 정보
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="relative flex flex-col gap-5 px-7 py-7">
            <div>
              <h2 className="text-[19px] font-extrabold tracking-tight text-white">연결 전달</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                터널을 켜면 외부에서 접속할 수 있는 HTTPS 주소가 만들어집니다. 그 주소가 담긴 프롬프트를 복사해 피클 채팅에 붙여넣으면
                바로 연결돼요.
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-ink-900/40 p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="label">터널 방식</span>
                <span className="text-[10px] text-slate-500">대시보드 · 연결 탭에서 언제든 바꿀 수 있어요</span>
              </div>
              <TunnelModePicker
                value={mode}
                disabled={tunnelRunning || tunnelStatus === 'starting'}
                onChange={(next) =>
                  void run('tunnel-mode', () => api.configureTunnel({ mode: next }), `터널 방식: ${tunnelModeTitle(next)}`)
                }
              />
              <div className="mt-3">
                <TunnelModeFields state={state} onToast={onToast} compact />
              </div>
            </div>

            <div className={`rounded-xl border p-4 ${tunnelPanel.tone}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${tunnelPanel.dot}`} />
                  <div className="min-w-0">
                    <p className="text-[13px] font-bold text-white">{tunnelPanel.title}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">{tunnelPanel.detail}</p>
                    {tunnelRunning && (
                      <code className="mono mt-1.5 block truncate rounded bg-black/30 px-2 py-1 text-[11px] text-mint-300">
                        {state.tunnel.url}
                      </code>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {tunnelRunning ? (
                    <button
                      type="button"
                      className="btn-ghost !py-1.5 !text-[11px]"
                      disabled={busy === 'tunnel'}
                      onClick={() => void run('tunnel', () => api.stopTunnel(), '터널을 멈췄습니다.')}
                    >
                      끄기
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary !py-1.5 !text-[11.5px]"
                      disabled={!modeReady || busy === 'tunnel' || tunnelStatus === 'starting'}
                      onClick={() => void run('tunnel', () => api.startTunnel())}
                    >
                      {tunnelStatus === 'starting' ? '연결 중…' : tunnelStatus === 'error' ? '다시 시도' : '터널 시작'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-mint-400/25 bg-mint-400/[0.05] p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="label text-mint-300/80">피클에게 넘겨줄 프롬프트</span>
                <div className="flex items-center gap-2">
                  <CopyButton
                    text={prompt}
                    label="프롬프트 복사"
                    className="btn-primary !py-1.5 !text-[11.5px]"
                    onDone={() =>
                      onToast(
                        tunnelRunning
                          ? '복사됨 — 피클 채팅에 붙여넣으면 바로 연결됩니다.'
                          : '복사됨 — 다만 지금은 PC 안 주소만 담겼습니다. 터널을 켠 뒤 다시 복사해 주세요.',
                      )
                    }
                  />
                </div>
              </div>
              <pre className="mono max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-white/10 bg-ink-950/80 p-3 text-[11px] leading-relaxed text-slate-300">
                {prompt}
              </pre>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-500">
                <Badge tone={state.execMode === 'auto' ? 'rose' : state.execMode === 'approve' ? 'amber' : 'mint'}>
                  명령 실행 {EXEC_OPTIONS.find((o) => o.mode === state.execMode)?.title}
                </Badge>
                <Badge tone={state.screenCapture.enabled ? 'sky' : 'neutral'}>
                  화면 읽기 {state.screenCapture.enabled ? '켜짐' : '꺼짐'}
                </Badge>
                {!tunnelRunning && (
                  <span className="text-[10.5px] text-amber-200/80">
                    터널을 켜면 주소가 HTTPS 로 바뀝니다 — 그때 다시 복사하세요.
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-ink-900/60 p-4 text-[11px] leading-relaxed text-slate-400">
              <p className="mb-1 font-bold text-slate-200">이것만 기억하세요</p>
              <ul className="space-y-1">
                <li>· 토큰이 담긴 프롬프트는 비밀번호와 같습니다. 아무 데나 붙여넣지 마세요.</li>
                <li>
                  ·{' '}
                  {mode === 'quick'
                    ? '터널 주소는 켤 때마다 바뀝니다. 바뀌면 새 프롬프트를 다시 복사하면 됩니다.'
                    : '고정 주소는 바뀌지 않습니다. 연결이 끊기면 터널만 다시 켜면 됩니다.'}
                </li>
                <li>· 의심스러우면 우측 상단의 <b className="text-rose-200">긴급 차단</b>으로 즉시 끊을 수 있습니다.</li>
              </ul>
            </div>

            <div className="flex items-center justify-between">
              <button type="button" className="btn-ghost !py-2 !text-xs" onClick={() => setStep(1)}>
                이전
              </button>
              <button type="button" className="btn-primary min-w-[140px] !py-2 !text-xs" disabled={busy === 'finish'} onClick={() => void finish()}>
                끝내기
              </button>
            </div>
          </div>
        )}
      </div>

      <p className="text-center text-[10.5px] text-slate-600">
        데이터 폴더: {state.dataDir} · 허용 폴더 밖 접근은 항상 403으로 거부됩니다.
      </p>
    </div>
  );
}
