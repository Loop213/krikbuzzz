import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import type { ScoreboardView } from '../types';
import { formatStrikeRate } from './Scoreboard';

interface FullScorecardProps {
  scoreboard: ScoreboardView | null;
  loading: boolean;
}

export function FullScorecard({ scoreboard, loading }: FullScorecardProps) {
  const [tab, setTab] = useState<'batting' | 'bowling'>('batting');

  if (loading && !scoreboard) {
    return (
      <section className="kb-card p-5" aria-busy="true">
        <div className="h-5 w-36 animate-pulse rounded bg-[#142a21]" />
        <div className="mt-4 h-36 animate-pulse rounded-xl bg-[#142a21]" />
      </section>
    );
  }

  if (!scoreboard) {
    return (
      <section className="kb-card p-5 text-center text-sm text-slate-400">
        Full scorecard will appear once match data loads.
      </section>
    );
  }

  return (
    <section className="kb-card min-w-0 overflow-hidden p-4 sm:p-5" aria-label="Full scorecard">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
            <ClipboardList className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Full Scorecard
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Innings {scoreboard.innings} · {scoreboard.battingTeam} ({scoreboard.totalRuns}/{scoreboard.totalWickets}, {scoreboard.oversCompleted} ov)
          </p>
        </div>

        <div
          className="inline-flex rounded-xl border border-[#1a3026] bg-[#06100c] p-1"
          role="tablist"
          aria-label="Scorecard view"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'batting'}
            onClick={() => setTab('batting')}
            className={`min-h-11 rounded-lg px-4 text-xs font-bold transition ${
              tab === 'batting' ? 'bg-emerald-500 text-[#050d0a]' : 'text-slate-300 hover:text-white'
            }`}
          >
            Batting
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bowling'}
            onClick={() => setTab('bowling')}
            className={`min-h-11 rounded-lg px-4 text-xs font-bold transition ${
              tab === 'bowling' ? 'bg-emerald-500 text-[#050d0a]' : 'text-slate-300 hover:text-white'
            }`}
          >
            Bowling
          </button>
        </div>
      </div>

      {tab === 'batting' ? (
        scoreboard.batsmen.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[#244335] py-8 text-center text-sm text-slate-400">
            No batting entries yet.
          </p>
        ) : (
          <div className="w-full max-w-full overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums sm:text-sm">
              <caption className="visually-hidden">{scoreboard.battingTeam} batting scorecard</caption>
              <thead className="border-b border-[#1a3026] text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  <th scope="col" className="py-2.5 pr-3 font-semibold">Batter</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">R</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">B</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">4s</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">6s</th>
                  <th scope="col" className="py-2.5 pl-2 text-right font-semibold">SR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#13261e]">
                {scoreboard.batsmen.map((b) => (
                  <tr key={b.name} className={b.isOnStrike ? 'bg-emerald-500/[0.05]' : undefined}>
                    <th scope="row" className="py-2.5 pr-3 font-semibold text-slate-100">
                      <span className="inline-flex items-center gap-1">
                        {b.name}
                        {b.isOnStrike && <span className="text-emerald-400">*</span>}
                      </span>
                      <span className="block text-xs font-normal text-slate-400">
                        {b.isOut ? b.dismissal : 'not out'}
                      </span>
                    </th>
                    <td className="px-2 py-2.5 text-right font-extrabold text-white">{b.runs}</td>
                    <td className="px-2 py-2.5 text-right text-slate-300">{b.balls}</td>
                    <td className="px-2 py-2.5 text-right text-blue-300">{b.fours}</td>
                    <td className="px-2 py-2.5 text-right text-purple-300">{b.sixes}</td>
                    <td className="py-2.5 pl-2 text-right text-slate-300">
                      {formatStrikeRate(b.runs, b.balls)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#1a3026] pt-3 text-xs text-slate-400 tabular-nums">
              <span>
                Extras: <strong className="text-slate-200">{scoreboard.extras.total}</strong> (wides{' '}
                {scoreboard.extras.wides}, no-balls {scoreboard.extras.noBalls})
              </span>
              <span>
                Total: <strong className="text-white">{scoreboard.totalRuns}/{scoreboard.totalWickets}</strong> ({scoreboard.oversCompleted} ov)
              </span>
            </div>
          </div>
        )
      ) : scoreboard.bowlers.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[#244335] py-8 text-center text-sm text-slate-400">
          No bowling figures yet.
        </p>
      ) : (
        <div className="w-full max-w-full overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums sm:text-sm">
            <caption className="visually-hidden">{scoreboard.bowlingTeam} bowling scorecard</caption>
            <thead className="border-b border-[#1a3026] text-xs uppercase tracking-wider text-slate-400">
              <tr>
                <th scope="col" className="py-2.5 pr-3 font-semibold">Bowler</th>
                <th scope="col" className="px-2 py-2.5 text-right font-semibold">O</th>
                <th scope="col" className="px-2 py-2.5 text-right font-semibold">R</th>
                <th scope="col" className="px-2 py-2.5 text-right font-semibold">W</th>
                <th scope="col" className="px-2 py-2.5 text-right font-semibold">WD/NB</th>
                <th scope="col" className="py-2.5 pl-2 text-right font-semibold">Econ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#13261e]">
              {scoreboard.bowlers.map((bw) => (
                <tr key={bw.name} className={bw.isCurrent ? 'bg-emerald-500/[0.05]' : undefined}>
                  <th scope="row" className="py-2.5 pr-3 font-semibold text-slate-100">
                    {bw.name}
                    {bw.isCurrent && (
                      <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                        Now
                      </span>
                    )}
                  </th>
                  <td className="px-2 py-2.5 text-right text-slate-300">{bw.overs}</td>
                  <td className="px-2 py-2.5 text-right text-slate-300">{bw.runsConceded}</td>
                  <td className="px-2 py-2.5 text-right font-extrabold text-red-300">{bw.wickets}</td>
                  <td className="px-2 py-2.5 text-right text-yellow-200/90">
                    {bw.wides}/{bw.noBalls}
                  </td>
                  <td className="py-2.5 pl-2 text-right text-slate-300">{bw.economy.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
