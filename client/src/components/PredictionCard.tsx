import { useEffect, useState } from 'react';
import { Lock, Target, CheckCircle2, X } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { PredictionResultEvent, ScoreboardView, UserPrediction } from '../types';

interface PredictionCardProps {
  matchId: string;
  scoreboard: ScoreboardView | null;
  myPredictions: UserPrediction[];
  lastResult: PredictionResultEvent | null;
  disabledReason?: string | null;
  onDismissResult: () => void;
  onPredictionCreated: (pred: UserPrediction) => void;
}

const BUCKETS: Array<{ value: '0-5' | '6-10' | '11+'; label: string; desc: string }> = [
  { value: '0-5', label: '0–5', desc: 'Quiet over' },
  { value: '6-10', label: '6–10', desc: 'Steady over' },
  { value: '11+', label: '11+', desc: 'Big over' },
];

export function PredictionCard({
  matchId,
  scoreboard,
  myPredictions,
  lastResult,
  disabledReason,
  onDismissResult,
  onPredictionCreated,
}: PredictionCardProps) {
  const { user, openAuthModal } = useAuth();
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const matchCycle = scoreboard?.matchCycle ?? 1;
  const innings = scoreboard?.innings ?? 1;
  const currentOver = scoreboard?.currentOver ?? 1;
  const openOver = scoreboard?.nextPredictionOver ?? null;
  // Never allow displaying a stale/past over number as "Open" while match is ahead!
  const isOpen = Boolean(
    !disabledReason &&
      scoreboard?.predictionOverOpen &&
      !scoreboard?.matchEnded &&
      openOver !== null &&
      openOver >= currentOver &&
      openOver <= (scoreboard?.oversLimit ?? 20)
  );

  // Clear feedback immediately when match cycle, innings, or target over advances
  // so stale messages like "Locked in 0-5 for Over 15" NEVER stick around!
  useEffect(() => {
    setFeedback(null);
  }, [matchCycle, innings, openOver]);

  // Only show prediction result banner if it belongs to the active match cycle
  const visibleResult =
    lastResult && lastResult.matchCycle === matchCycle ? lastResult : null;

  const existingForOpenOver = openOver
    ? myPredictions.find((p) => p.innings === innings && p.over === openOver)
    : undefined;

  // Show only predictions from the CURRENT innings so old innings picks never confuse the user
  const currentInningsPicks = myPredictions
    .filter((p) => p.innings === innings)
    .sort((a, b) => b.over - a.over);

  const lockedReason = disabledReason
    ? disabledReason
    : !scoreboard
      ? 'Waiting for match state…'
      : scoreboard.matchEnded
        ? 'Match completed — next cycle starts shortly.'
        : openOver === null
          ? 'Innings complete — predictions reopen next innings.'
          : `Over ${currentOver} has already started.`;

  const handlePredict = async (bucket: '0-5' | '6-10' | '11+') => {
    if (!user) {
      openAuthModal();
      return;
    }
    if (!isOpen || openOver === null) return;

    setSubmitting(bucket);
    setFeedback(null);
    try {
      const created = await api.submitPrediction(matchId, { innings, over: openOver, bucket });
      onPredictionCreated(created);
      setFeedback({
        kind: 'ok',
        text: `Locked "${bucket}" for Innings ${innings}, Over ${openOver}.`,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setFeedback({ kind: 'error', text: err.message });
      } else {
        setFeedback({ kind: 'error', text: 'Could not submit prediction. Please retry.' });
      }
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <section className="kb-card min-w-0 p-4 sm:p-5" aria-label="Over runs prediction">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
            <Target className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Over Runs Prediction
          </h2>
          <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
            Now: Innings {innings} · Over {currentOver} (extras count toward over runs)
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${
            isOpen
              ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
              : 'border-slate-600/50 bg-slate-800/60 text-slate-300'
          }`}
        >
          {!isOpen && <Lock className="h-3 w-3" aria-hidden="true" />}
          {isOpen ? `Open · Over ${openOver}` : 'Locked'}
        </span>
      </div>

      {/* Auto-expiring settled result banner (max ~8s, active cycle only) */}
      {visibleResult && (
        <div
          role="status"
          className="mt-3 flex items-start justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-3 py-2.5 text-xs text-emerald-100 tabular-nums"
        >
          <span>
            <strong className="text-emerald-300">
              Inn {visibleResult.innings} · Over {visibleResult.over} settled:
            </strong>{' '}
            {visibleResult.actualRuns} runs (bucket <strong>{visibleResult.actualBucket}</strong>).
          </span>
          <button
            type="button"
            onClick={onDismissResult}
            aria-label="Dismiss settled over notice"
            className="shrink-0 rounded p-0.5 text-emerald-200/80 hover:bg-emerald-500/20 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {!isOpen && (
        <p className="mt-3 flex items-center gap-2 rounded-xl border border-[#244335] bg-[#06100c] px-3 py-2 text-xs text-slate-300">
          <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          <span>{lockedReason}</span>
        </p>
      )}

      {existingForOpenOver ? (
        <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-emerald-500/45 bg-emerald-500/12 p-3.5 text-sm text-emerald-100">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
          <span>
            Picked <strong className="text-white">{existingForOpenOver.bucket}</strong> for Innings{' '}
            {innings}, Over {openOver}. Points score once over ends.
          </span>
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-3 gap-2.5">
          {BUCKETS.map((b) => {
            const isSelected = submitting === b.value;
            return (
              <button
                key={b.value}
                type="button"
                disabled={!isOpen || submitting !== null}
                onClick={() => void handlePredict(b.value)}
                className={`flex min-h-[60px] flex-col items-center justify-center rounded-xl border px-2 py-2.5 text-center transition ${
                  isSelected
                    ? 'border-emerald-400 bg-emerald-500/25 text-white ring-2 ring-emerald-400/50'
                    : 'border-[#244335] bg-[#06100c] text-white hover:border-emerald-400 hover:bg-emerald-500/12'
                } disabled:cursor-not-allowed disabled:opacity-45`}
              >
                <span className="text-lg font-extrabold leading-tight tabular-nums">
                  {submitting === b.value ? '…' : b.label}
                </span>
                <span className="mt-0.5 text-[11px] font-medium text-slate-400">{b.desc}</span>
              </button>
            );
          })}
        </div>
      )}

      <p className="mt-3 text-[11px] text-slate-400">
        Scoring: <strong className="text-emerald-300">10 pts</strong> exact ·{' '}
        <strong className="text-slate-200">3 pts</strong> adjacent · 0 pts miss.
      </p>

      {!user && (
        <button
          type="button"
          onClick={openAuthModal}
          className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-4 text-sm font-bold text-emerald-300 transition hover:bg-emerald-500/20"
        >
          {isOpen && openOver ? `Sign in to predict over ${openOver}` : 'Sign in to predict'}
        </button>
      )}

      {feedback && (
        <p
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`mt-3 rounded-xl border px-3 py-2 text-xs ${
            feedback.kind === 'error'
              ? 'border-red-500/45 bg-red-500/10 text-red-200'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          {feedback.text}
        </p>
      )}

      {currentInningsPicks.length > 0 && (
        <div className="mt-4 border-t border-[#1a3026] pt-3">
          <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Innings {innings} picks
          </h3>
          <ul className="space-y-1.5 text-xs tabular-nums">
            {currentInningsPicks.slice(0, 3).map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between rounded-lg bg-[#06100c] px-3 py-2"
              >
                <span className="text-slate-300">
                  Over {p.over} · <strong className="text-white">{p.bucket}</strong>
                </span>
                {p.status === 'scored' ? (
                  <span className="font-bold text-emerald-300">
                    {p.actualRuns} runs → +{p.pointsAwarded} pts
                  </span>
                ) : (
                  <span className="font-semibold text-yellow-200">Pending</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
