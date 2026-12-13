import { useEffect, useRef, useState } from 'react';
import type { AppState, TunnelMode } from '../../shared/types';
import { api, TUNNEL_MODE_OPTIONS, tunnelModeTitle } from './api';
import { Badge, Toggle } from './ui';

/** 터널 방식 3가지 중 하나를 고르는 카드 (라디오) */
export function TunnelModePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: TunnelMode;
  onChange: (mode: TunnelMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {TUNNEL_MODE_OPTIONS.map((option) => {
        const active = value === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(option.mode)}
            className={`rounded-xl border p-3 text-left transition disabled:opacity-50 ${
              active
                ? 'border-mint-400/50 bg-mint-400/[0.07] shadow-[0_0_0_1px_rgba(62,224,165,0.2)_inset]'
                : 'border-white/[0.07] bg-ink-900/50 hover:border-white/20'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className={`text-[12.5px] font-bold ${active ? 'text-white' : 'text-slate-300'}`}>{option.title}</span>
              <span className={`h-3.5 w-3.5 shrink-0 rounded-full border ${active ? 'border-mint-400 bg-mint-400' : 'border-white/25'}`} />
            </div>
            <p className={`mt-1.5 text-[10.5px] leading-relaxed ${active ? option.tone : 'text-slate-500'}`}>{option.desc}</p>
          </button>
        );
      })}
    </div>
  );
}

function TailscaleStatus({ state }: { state: AppState }) {
  const ts = state.tunnel.tailscale;
  const rows: Array<{ label: string; value: string; ok?: boolean }> = [
    { label: 'CLI', value: ts?.installed ? '설치됨' : '없음', ok: ts?.installed === true },
    { label: '로그인', value: ts?.loggedIn ? '되어 있음' : '안 되어 있음', ok: ts?.loggedIn === true },
    { label: 'tailnet 주소', value: ts?.publicUrl ?? ts?.dnsName ?? '—', ok: Boolean(ts?.publicUrl) },
  ];
  return (
    <div className="space-y-2">
      <div className="grid gap-1.5 sm:grid-cols-3">
        {rows.map((row) => (
          <div key={row.label} className="rounded-lg border border-white/[0.06] bg-ink-900/60 px-2.5 py-1.5">
            <div className="text-[9.5px] uppercase tracking-wider text-slate-500">{row.label}</div>
            <div className={`truncate font-mono text-[10.5px] ${row.ok ? 'text-mint-300' : 'text-slate-400'}`} title={row.value}>
              {row.value}
            </div>
          </div>
        ))}
      </div>
      {ts?.error && (
        <p className="rounded-lg border border-amber-400/30 bg-amber-400/[0.06] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-amber-100">
          {ts.error}
        </p>
      )}
      <p className="text-[10.5px] leading-relaxed text-slate-500">
        Tailscale이 없다면 <code className="mono text-slate-300">winget install --id Tailscale.Tailscale</code> (또는
        tailscale.com/download)로 설치하고, 앱에서 로그인한 뒤 <code className="mono text-slate-300">tailscale up</code> 하세요.
        Funnel은 tailnet에서 HTTPS 인증서와 funnel 노드 허용이 켜져 있어야 열립니다.
      </p>
    </div>
  );
}

/**
 * 선택한 터널 방식에 맞는 입력 칸·상태를 보여줍니다.
 * - Cloudflare 고정: 터널 토큰(암호화 저장) + 고정 주소 + HTTP/2 옵션
 * - Tailscale Funnel: CLI/로그인/tailnet 주소 확인
 * - 빠른 임시: 설정 없음
 */
export function TunnelModeFields({
  state,
  onToast,
  compact = false,
}: {
  state: AppState;
  onToast: (message: string) => void;
  compact?: boolean;
}) {
  const mode: TunnelMode = state.tunnel.mode ?? 'quick';
  const [publicUrlDraft, setPublicUrlDraft] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const [http2, setHttp2] = useState(state.tunnel.http2 === true);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const urlEdited = useRef(false);

  // Cloudflare 고정 모드에서 저장된 주소를 입력 칸에 채웁니다. 사용자가 직접 고친 뒤에는 덮어쓰지 않습니다.
  useEffect(() => {
    if (mode !== 'cloudflare-named' || urlEdited.current) return;
    setPublicUrlDraft(state.tunnel.fixedUrl ?? '');
  }, [mode, state.tunnel.fixedUrl]);

  useEffect(() => {
    setHttp2(state.tunnel.http2 === true);
  }, [state.tunnel.http2]);

  const saveNamed = async () => {
    setSaving(true);
    try {
      const result = await api.configureTunnel({
        mode: 'cloudflare-named',
        publicUrl: publicUrlDraft,
        token: tokenDraft.trim() ? tokenDraft.trim() : undefined,
        http2,
      });
      onToast(result.message);
      if (result.ok) setTokenDraft('');
    } catch (error) {
      onToast(error instanceof Error ? error.message : '터널 설정을 저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  };

  const clearToken = async () => {
    if (!window.confirm('저장된 Cloudflare 터널 토큰을 삭제할까요? 다시 쓰려면 토큰을 새로 붙여넣어야 합니다.')) return;
    setSaving(true);
    try {
      const result = await api.configureTunnel({ mode: 'cloudflare-named', clearToken: true });
      onToast(result.message);
    } catch (error) {
      onToast(error instanceof Error ? error.message : '토큰을 삭제하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  };

  const checkTailscale = async () => {
    setChecking(true);
    try {
      const status = await api.checkTailscale();
      if (!status.installed) onToast('Tailscale이 설치되어 있지 않습니다.');
      else if (!status.loggedIn) onToast(status.error ?? 'Tailscale 로그인이 필요합니다.');
      else onToast(`Tailscale 준비됨${status.publicUrl ? ` — ${status.publicUrl}` : ''}`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Tailscale 상태를 확인하지 못했습니다.');
    } finally {
      setChecking(false);
    }
  };

  if (mode === 'quick') {
    return (
      <p className="rounded-lg border border-white/[0.06] bg-ink-900/40 px-3 py-2 text-[10.5px] leading-relaxed text-slate-500">
        추가 설정이 필요 없습니다. 터널을 켤 때마다 <span className="text-slate-300">https://….trycloudflare.com</span> 주소가 새로
        만들어지므로, 주소가 바뀌면 연결 정보를 다시 복사해 피클에게 보내면 됩니다.
      </p>
    );
  }

  if (mode === 'tailscale-funnel') {
    return (
      <div className="space-y-2.5">
        <TailscaleStatus state={state} />
        <button
          type="button"
          className="btn-ghost !py-1.5 !text-[11px]"
          disabled={checking || state.tunnel.status === 'starting'}
          onClick={() => void checkTailscale()}
        >
          {checking ? '확인 중…' : 'Tailscale 상태 새로고침'}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="label">고정 주소</span>
          {state.tunnel.tokenSaved ? <Badge tone="mint" dot>토큰 저장됨</Badge> : <Badge tone="amber">토큰 필요</Badge>}
        </div>
        <input
          className="w-full rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11.5px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-mint-400/50"
          value={publicUrlDraft}
          onChange={(event) => {
            urlEdited.current = true;
            setPublicUrlDraft(event.target.value);
          }}
          placeholder="https://pc.okgood0211.blog"
          spellCheck={false}
        />
        {!compact && (
          <p className="mt-1 text-[10px] leading-relaxed text-slate-600">
            Cloudflare에서 이 터널에 연결한 도메인입니다. http:// 는 https:// 로 바꿔 저장하고, 경로·공백은 정리합니다.
          </p>
        )}
      </div>

      <div>
        <span className="label mb-1 block">터널 토큰</span>
        <input
          type="password"
          autoComplete="off"
          className="w-full rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11.5px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-mint-400/50"
          value={tokenDraft}
          onChange={(event) => setTokenDraft(event.target.value)}
          placeholder={
            state.tunnel.tokenSaved
              ? `저장됨 (${state.tunnel.tokenMasked ?? '••••'}) — 바꾸려면 새 토큰 붙여넣기`
              : 'Zero Trust > Networks > Tunnels > 토큰 복사'
          }
          spellCheck={false}
        />
        <p className="mt-1 text-[10px] leading-relaxed text-slate-600">
          토큰은 Windows DPAPI(맥은 Keychain)로 암호화해 저장하고, 화면·로그에 평문으로 남기지 않습니다. 저장 후에는 전체 값을 다시
          보여주지 않습니다.
        </p>
      </div>

      <Toggle
        checked={http2}
        onChange={setHttp2}
        label="HTTP/2 강제 (QUIC이 막히는 회선)"
        description="cloudflared 에 --protocol http2 를 붙여 실행합니다. 기본은 자동입니다."
      />

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary !py-1.5 !text-[11.5px]" disabled={saving} onClick={() => void saveNamed()}>
          {saving ? '저장 중…' : '고정 터널 설정 저장'}
        </button>
        {state.tunnel.tokenSaved && (
          <button
            type="button"
            className="text-[10.5px] font-semibold text-slate-500 hover:text-rose-300"
            disabled={saving}
            onClick={() => void clearToken()}
          >
            토큰 삭제
          </button>
        )}
        <span className="text-[10px] text-slate-600">{tunnelModeTitle(mode)}</span>
      </div>
    </div>
  );
}
