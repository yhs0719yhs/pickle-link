import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState, ApprovalRequest, RequestLogEntry, UpdateState } from '../../shared/types';
import { api } from './api';
import { Dashboard } from './Dashboard';
import { Onboarding } from './Onboarding';
import { Badge } from './ui';

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const tailscaleSynced = useRef(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const first = await api.getState();
      if (!alive) return;
      setState(first);
      // 앱을 켠 직후에는 Tailscale 서비스가 준비 중이라 상태가 미로그인으로 보일 수 있습니다.
      // 화면이 한 번 직접 최신 상태를 물어 "상태 새로고침" 없이도 바로 로그인됨으로 맞춥니다.
      const tailscale = first.tunnel?.tailscale;
      // 로그인·설치가 진행 중일 때는 그 작업이 상태를 직접 갱신합니다.
      if (!tailscaleSynced.current && tailscale?.installed && !tailscale.loggedIn && !tailscale.busy) {
        tailscaleSynced.current = true;
        try {
          await api.checkTailscale();
        } catch {
          /* 확인 실패는 화면 상태로만 보여줍니다. */
        }
      }
    })();
    const offState = api.onStateUpdate((s) => {
      setState(s);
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
    const offUpdate = api.onUpdate((update: UpdateState) => {
      setState((cur) => (cur ? { ...cur, update } : cur));
    });
    return () => {
      alive = false;
      offState();
      offLog();
      offApproval();
      offUpdate();
    };
  }, [showToast]);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const respondApproval = async (approval: ApprovalRequest, approved: boolean) => {
    try {
      await api.respondApproval(approval.id, approved);
      setState((cur) =>
        cur ? { ...cur, pendingApprovals: cur.pendingApprovals.filter((p) => p.id !== approval.id) } : cur,
      );
      showToast(approved ? '명령을 승인했습니다.' : '명령을 거부했습니다.');
    } catch {
      showToast('응답을 보내지 못했습니다.');
    }
  };

  if (!state) {
    return <div className="grid h-full place-items-center text-sm text-slate-500">PickleLink 불러오는 중…</div>;
  }

  return (
    <div className="relative min-h-full">
      {state.onboardingCompleted ? (
        <Dashboard state={state} onToast={showToast} />
      ) : (
        <Onboarding state={state} onToast={showToast} onDone={() => showToast('설정 완료 — 이제 대시보드에서 연결 정보를 복사하세요.')} />
      )}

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
              <button type="button" className="btn-ghost flex-1" onClick={() => void respondApproval(approval, false)}>
                거부
              </button>
              <button type="button" className="btn-primary flex-1" onClick={() => void respondApproval(approval, true)}>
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

      {/* 온보딩 중에도 현재 단계를 알 수 있게 */}
      <span className="pointer-events-none fixed bottom-3 right-4 z-40 opacity-60">
        <Badge tone="neutral">v{state.version}</Badge>
      </span>
    </div>
  );
}
