import type { ScoreboardView } from '../types';

interface MobileMiniScoreBarProps {
  scoreboard: ScoreboardView | null;
}

export function MobileMiniScoreBar({ scoreboard }: MobileMiniScoreBarProps) {
  if (!scoreboard) return null;

  const shortBatting =
    scoreboard.battingTeam === scoreboard.teamA ? scoreboard.teamAShort : scoreboard.teamBShort;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-20 border-t border-[#1e3b2e] bg-[#06110c]/96 px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur-md lg:hidden"
      aria-label="Sticky mini scoreboard"
    >
      <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 text-sm tabular-nums">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 animate-live-dot" aria-hidden="true" />
          <span className="font-bold text-emerald-300">{shortBatting}</span>
          <span className="text-base font-black text-white">
            {scoreboard.totalRuns}/{scoreboard.totalWickets}
          </span>
          <span className="text-xs font-medium text-slate-400">({scoreboard.oversCompleted} ov)</span>
        </div>

        <div className="shrink-0 text-right text-xs font-semibold text-slate-200">
          {scoreboard.target !== null ? (
            <span className="text-emerald-300">Target {scoreboard.target}</span>
          ) : (
            <span>CRR {scoreboard.runRate.toFixed(2)}</span>
          )}
        </div>
      </div>
    </div>
  );
}
