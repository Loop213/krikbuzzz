import { Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '../types';

interface LeaderboardProps {
  entries: LeaderboardEntry[];
  loading: boolean;
}

function rankBadgeStyle(rank: number): string {
  if (rank === 1) return 'bg-amber-400/20 text-amber-300 border-amber-400/50'; // Gold
  if (rank === 2) return 'bg-slate-300/20 text-slate-200 border-slate-300/50'; // Silver
  if (rank === 3) return 'bg-orange-400/20 text-orange-300 border-orange-400/50'; // Bronze
  return 'bg-[#0b1712] text-slate-400 border-[#1f3b2e]';
}

export function Leaderboard({ entries, loading }: LeaderboardProps) {
  return (
    <section className="kb-card min-w-0 p-4 sm:p-5" aria-label="Prediction leaderboard">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
          <Trophy className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          Leaderboard
        </h2>
        <span className="text-xs text-slate-400">Live rankings</span>
      </div>

      {loading && entries.length === 0 ? (
        <div className="space-y-2" aria-busy="true">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-11 animate-pulse rounded-xl bg-[#12261e]" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#244335] bg-[#06100c]/70 px-4 py-6 text-center text-sm text-slate-400">
          No predictions scored yet. Predict an over to climb to #1!
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <caption className="visually-hidden">Prediction leaderboard sorted by points</caption>
            <thead className="border-b border-[#1a3026] text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th scope="col" className="py-2 pr-2 font-semibold">Rank</th>
                <th scope="col" className="py-2 pr-2 font-semibold">Fan</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">Exact</th>
                <th scope="col" className="py-2 pl-2 text-right font-semibold">Pts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#13261e]">
              {entries.slice(0, 10).map((entry) => (
                <tr key={entry.userId}>
                  <td className="py-2.5 pr-2">
                    <span
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-full border text-xs font-extrabold ${rankBadgeStyle(entry.rank)}`}
                    >
                      {entry.rank}
                    </span>
                  </td>
                  <th
                    scope="row"
                    className="max-w-[140px] truncate py-2.5 pr-2 font-semibold text-slate-100"
                  >
                    {entry.name}
                  </th>
                  <td className="px-2 py-2.5 text-right text-slate-400">{entry.exactHits}</td>
                  <td className="py-2.5 pl-2 text-right text-base font-extrabold text-emerald-300">
                    {entry.points}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
