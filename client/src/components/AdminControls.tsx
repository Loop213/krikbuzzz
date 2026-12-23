import { useState } from 'react';
import { Pause, Play, ShieldCheck, StepForward } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface AdminControlsProps {
  matchId: string;
}

export function AdminControls({ matchId }: AdminControlsProps) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string>('');

  if (user?.role !== 'admin' && user?.role !== 'super_admin') return null;

  const runAction = async (action: 'step' | 'start' | 'pause' | 'speed', intervalMs?: number) => {
    setBusy(true);
    setStatus('');
    try {
      const resp = await api.simulate(matchId, { action, intervalMs });
      setStatus(
        `${action.toUpperCase()} ok · ${resp.simulator.running ? 'Running' : 'Paused'} (${resp.simulator.intervalMs}ms)`
      );
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="kb-card border-emerald-500/30 bg-[#0b1b14] p-4" aria-label="Admin simulator controls">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-300">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Admin Controls
          </h2>
          {status && <span className="text-xs text-slate-300">{status}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction('step')}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 text-xs font-bold text-[#050d0a] transition hover:bg-emerald-400 disabled:opacity-50"
          >
            <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
            Bowl 1 Ball
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction('start', 2500)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Start (2.5s)
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction('pause')}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/15 px-3.5 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 disabled:opacity-50"
          >
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            Pause
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction('speed', 1000)}
            className="inline-flex min-h-11 items-center rounded-xl border border-[#244335] bg-[#06100c] px-3.5 text-xs font-semibold text-slate-200 transition hover:border-emerald-400 disabled:opacity-50"
          >
            Fast (1s)
          </button>
        </div>
      </div>
    </section>
  );
}
