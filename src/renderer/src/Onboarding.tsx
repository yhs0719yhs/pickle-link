import { useCallback, useMemo, useState } from 'react';
import type { AppState, ScreenPreview } from '../../shared/types';
import { api, connectionPrompt, EXEC_OPTIONS } from './api';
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

  const prompt = useMemo(() => connectionPrompt(state), [state]);
  const cloudflaredReady = state.tunnel.cloudflared.found;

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
        <StepDots current={step} labels={STEPS} />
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
                ['🔒', '토큰 하나로만 열리는 로컬 API', '주소를 알아도 토큰이 없으면 아무것도 못 합니다.'],
                ['⚡', '상주 셸 세션으로 빠른 명령 실행', '매 요청마다 프로세스를 새로 띄우지 않습니다.'],
                ['🫧', '작업 알림은 물방울로 살짝', '화면 위로 내려왔다가 조용히 사라집니다.'],
              ].map(([icon, title, desc]) => (
                <li key={title} className="flex items-start gap-3 rounded-xl border border-white/[0.06] bg-ink-900/60 px-3.5 py-2.5">
                  <span className="text-base leading-6">{icon}</span>
                  <span>
                    <span className="block text-[12.5px] font-bold text-slate-200">{title}</span>
                    <span className="block text-[11px] text-slate-500">{desc}</span>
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
                터널 도구를 준비하고, 피클이 다뤄도 되는 범위를 정합니다. 나중에 대시보드에서 언제든 바꿀 수 있어요.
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
                        ? '설치되어 있습니다. 공유기 설정 없이 HTTPS 주소를 만들 수 있어요.'
                        : '아직 없습니다. 공식 바이너리를 앱이 바로 내려받습니다.'}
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

            {/* 2) 권한 — cloudflared 가 준비되면 나타납니다 */}
            {!cloudflaredReady && (
              <div className="rounded-xl border border-dashed border-white/10 bg-ink-900/40 p-4 text-[11.5px] leading-relaxed text-slate-500">
                <p className="mb-1 font-bold text-slate-300">권한 설정은 cloudflared 설치 후에 열립니다</p>
                위의 <b className="text-slate-200">원클릭 설치</b>를 누르면 허용 폴더·명령 실행 모드·화면 읽기를 바로 정할 수 있어요.
              </div>
            )}
            {cloudflaredReady && (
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
            )}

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
                아래 프롬프트를 복사해 피클 채팅에 붙여넣으면, 피클이 이 PC에 바로 연결됩니다.
              </p>
            </div>

            <div className="rounded-xl border border-mint-400/25 bg-mint-400/[0.05] p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="label text-mint-300/80">피클에게 넘겨줄 프롬프트</span>
                <div className="flex items-center gap-2">
                  <CopyButton
                    text={prompt}
                    label="프롬프트 복사"
                    className="btn-primary !py-1.5 !text-[11.5px]"
                    onDone={() => onToast('복사됨 — 피클 채팅에 붙여넣으면 바로 연결됩니다.')}
                  />
                </div>
              </div>
              <pre className="mono max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-white/10 bg-ink-950/80 p-3 text-[11px] leading-relaxed text-slate-300">
                {prompt}
              </pre>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-500">
                <Badge tone={state.tunnel.status === 'running' ? 'mint' : 'neutral'} dot>
                  {state.tunnel.status === 'running' ? 'HTTPS 주소 준비됨' : '지금은 PC 안에서만 접근'}
                </Badge>
                <Badge tone={state.execMode === 'auto' ? 'rose' : state.execMode === 'approve' ? 'amber' : 'mint'}>
                  명령 실행 {EXEC_OPTIONS.find((o) => o.mode === state.execMode)?.title}
                </Badge>
                <Badge tone={state.screenCapture.enabled ? 'sky' : 'neutral'}>
                  화면 읽기 {state.screenCapture.enabled ? '켜짐' : '꺼짐'}
                </Badge>
                {state.tunnel.status !== 'running' && (
                  <button
                    type="button"
                    className="ml-auto text-[11px] font-semibold text-mint-300 hover:text-mint-200"
                    disabled={busy === 'tunnel' || !cloudflaredReady}
                    onClick={() => void run('tunnel', () => api.startTunnel())}
                  >
                    지금 터널 시작해 주소 만들기 →
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-ink-900/60 p-4 text-[11px] leading-relaxed text-slate-400">
              <p className="mb-1 font-bold text-slate-200">이것만 기억하세요</p>
              <ul className="space-y-1">
                <li>· 토큰이 담긴 프롬프트는 비밀번호와 같습니다. 아무 데나 붙여넣지 마세요.</li>
                <li>· 터널 주소는 켤 때마다 바뀝니다. 바뀌면 새 프롬프트를 다시 복사하면 됩니다.</li>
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
