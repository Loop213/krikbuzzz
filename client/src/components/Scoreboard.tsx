import { Flame, Target } from 'lucide-react';
import type { BallMessage, ScoreboardView } from '../types';

interface ScoreboardProps {
  scoreboard: ScoreboardView | null;
  recentOverBalls: BallMessage[];
  loading: boolean;
}

export function formatStrikeRate(runs: number, balls: number): string {
  if (balls <= 0) return '—';
  return ((runs / balls) * 100).toFixed(1);
}

export function getBallBadge(ball: BallMessage): { label: string; cls: string; title: string } {
  if (ball.wicket) {
    return {
      label: 'W',
      cls: 'bg-red-500 text-white border-red-400 shadow-sm shadow-red-900/40',
      title: `Wicket (${ball.wicketType || 'out'})`,
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: `${ball.runs}WD`,
      cls: 'bg-yellow-500/20 text-yellow-200 border-yellow-400/50',
      title: 'Wide ball',
    };
  }
  if (ball.extraType === 'no-ball') {
    return {
      label: `${ball.runs}NB`,
      cls: 'bg-yellow-500/25 text-yellow-200 border-yellow-400/60',
      title: 'No-ball',
    };
  }
  if (ball.batRuns === 6) {
    return {
      label: '6',
      cls: 'bg-purple-500 text-white border-purple-300 shadow-sm shadow-purple-900/40',
      title: 'Six runs',
    };
  }
  if (ball.batRuns === 4) {
    return {
      label: '4',
      cls: 'bg-blue-500 text-white border-blue-300 shadow-sm shadow-blue-900/40',
      title: 'Four runs',
    };
  }
  return {
    label: ball.runs === 0 ? '•' : String(ball.runs),
    cls: 'bg-[#12261e] text-slate-100 border-[#244335]',
    title: ball.runs === 0 ? 'Dot ball' : `${ball.runs} run${ball.runs === 1 ? '' : 's'}`,
  };
}

export function Scoreboard({ scoreboard, recentOverBalls, loading }: ScoreboardProps) {
  if (loading && !scoreboard) {
    return (
      <section className="kb-card p-5 sm:p-6" aria-busy="true" aria-label="Loading live scoreboard">
        <div className="h-5 w-52 animate-pulse rounded bg-[#142a21]" />
        <div className="mt-4 h-14 w-64 animate-pulse rounded-lg bg-[#142a21]" />
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <div className="h-24 animate-pulse rounded-xl bg-[#142a21]" />
          <div className="h-24 animate-pulse rounded-xl bg-[#142a21]" />
        </div>
      </section>
    );
  }

  if (!scoreboard) {
    return (
      <section className="kb-card p-6 text-center text-sm text-slate-300">
        No scorecard data yet. Waiting for the live match stream…
      </section>
    );
  }

  const scoreAnimKey = `${scoreboard.matchCycle}-${scoreboard.innings}-${scoreboard.totalRuns}-${scoreboard.totalWickets}-${scoreboard.oversCompleted}`;

  return (
    <section
      className="kb-card min-w-0 overflow-hidden bg-gradient-to-br from-[#0e2219] via-[#0b1712] to-[#07110d]"
      aria-label="Live scoreboard"
    >
      <div className="min-w-0 p-4 sm:p-6">
        {/* Match Heading & Cycle/Target Pills */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold tracking-tight text-white sm:text-2xl">
              {scoreboard.teamA} <span className="font-normal text-slate-400">vs</span> {scoreboard.teamB}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-emerald-300/90 tabular-nums">
              <span>T20 Live</span>
              <span aria-hidden="true">·</span>
              <span>Cycle #{scoreboard.matchCycle}</span>
              <span aria-hidden="true">·</span>
              <span>Innings {scoreboard.innings}</span>
              <span aria-hidden="true">·</span>
              <span>Over {scoreboard.currentOver}</span>
            </p>
          </div>

          {scoreboard.target !== null && (
            <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/12 px-3 py-1 text-xs font-bold text-emerald-300 tabular-nums">
              <Target className="h-3.5 w-3.5" aria-hidden="true" />
              Target {scoreboard.target}
            </div>
          )}
        </div>

        {/* Hero Score + KPI Strip */}
        <div className="mt-5 flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                {scoreboard.battingTeam}
              </p>
              {scoreboard.innings1 && scoreboard.innings === 2 && (
                <span className="rounded-md border border-[#1f3b2e] bg-[#07110d] px-2 py-0.5 text-[11px] font-medium text-slate-300 tabular-nums">
                  {scoreboard.innings1.battingTeam} {scoreboard.innings1.totalRuns}/{scoreboard.innings1.totalWickets} ({scoreboard.innings1.oversCompleted})
                </span>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 tabular-nums">
              <span
                key={scoreAnimKey}
                className="animate-score-pop text-4xl font-black leading-none tracking-tight text-white sm:text-6xl"
              >
                {scoreboard.totalRuns}/{scoreboard.totalWickets}
              </span>
              <span className="text-lg font-bold text-slate-300 sm:text-2xl">
                ({scoreboard.oversCompleted} ov)
              </span>
            </div>

            <p className="mt-2 text-sm font-semibold text-emerald-300">{scoreboard.statusText}</p>
          </div>

          {/* KPI Metric Tiles */}
          <div className="grid w-full grid-cols-3 gap-2 sm:w-auto sm:gap-2.5 tabular-nums">
            <div className="rounded-xl border border-[#1e3a2d] bg-[#06100c] px-3 py-2.5 text-center sm:min-w-[88px]">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">CRR</div>
              <div className="mt-0.5 text-lg font-extrabold text-white">{scoreboard.runRate.toFixed(2)}</div>
            </div>
            {scoreboard.target !== null && scoreboard.requiredRunRate !== null ? (
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 text-center sm:min-w-[88px]">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">RRR</div>
                <div className="mt-0.5 text-lg font-extrabold text-emerald-200">
                  {scoreboard.requiredRunRate.toFixed(2)}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#1e3a2d] bg-[#06100c] px-3 py-2.5 text-center sm:min-w-[88px]">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Target</div>
                <div className="mt-0.5 text-lg font-extrabold text-slate-300">—</div>
              </div>
            )}
            <div className="rounded-xl border border-[#1e3a2d] bg-[#06100c] px-3 py-2.5 text-center sm:min-w-[88px]">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">P&apos;ship</div>
              <div className="mt-0.5 text-lg font-extrabold text-white">
                {scoreboard.partnership.runs}
                <span className="ml-0.5 text-xs font-medium text-slate-400">
                  ({scoreboard.partnership.balls})
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Crease Batters + Current Bowler */}
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-[#1a3026] bg-[#06100c]/90 p-3.5 sm:p-4">
            <div className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <span>At the crease</span>
              <span>R (B) · SR</span>
            </div>
            <div className="space-y-2">
              {[scoreboard.striker, scoreboard.nonStriker].filter(Boolean).map((bat) => (
                <div key={bat!.name} className="flex min-w-0 items-center justify-between gap-2 text-xs tabular-nums sm:text-sm">
                  <span className="flex min-w-0 items-center gap-1.5 font-semibold text-slate-100">
                    {bat!.isOnStrike && (
                      <Flame className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-label="On strike" />
                    )}
                    <span className="truncate">
                      {bat!.name}
                      {bat!.isOnStrike ? '*' : ''}
                    </span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-slate-300">
                    <strong className="text-white">{bat!.runs}</strong>{' '}
                    <span className="text-slate-400">({bat!.balls})</span>
                    <span className="ml-1.5 hidden text-xs text-slate-400 sm:inline">
                      SR {formatStrikeRate(bat!.runs, bat!.balls)}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[#1a3026] bg-[#06100c]/90 p-3.5 sm:p-4">
            <div className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Current bowler</span>
              <span>W-R (Ov) · Econ</span>
            </div>
            {scoreboard.currentBowler ? (
              <div className="flex items-center justify-between gap-2 text-sm tabular-nums">
                <span className="truncate font-semibold text-slate-100">{scoreboard.currentBowler.name}</span>
                <span className="shrink-0 text-slate-300">
                  <strong className="text-white">
                    {scoreboard.currentBowler.wickets}-{scoreboard.currentBowler.runsConceded}
                  </strong>{' '}
                  <span className="text-slate-400">({scoreboard.currentBowler.overs})</span>
                  <span className="ml-2 text-xs text-slate-400">
                    {scoreboard.currentBowler.economy.toFixed(2)}
                  </span>
                </span>
              </div>
            ) : (
              <p className="text-sm text-slate-400">Waiting for first delivery…</p>
            )}
            <p className="mt-2.5 text-xs text-slate-400 tabular-nums">
              Extras: <strong className="text-slate-200">{scoreboard.extras.total}</strong> (WD{' '}
              {scoreboard.extras.wides}, NB {scoreboard.extras.noBalls})
            </p>
          </div>
        </div>

        {/* This Over Large Badges */}
        {(() => {
          const displayedOver = recentOverBalls.length > 0 ? recentOverBalls[0].over : scoreboard.currentOver;
          const isCompletedOver = displayedOver < scoreboard.currentOver;
          return (
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-[#1a3026] bg-[#06100c]/80 px-4 py-3">
              <span className="shrink-0 text-xs font-bold uppercase tracking-wider text-slate-300">
                {isCompletedOver ? `Last Over (${displayedOver})` : `This Over (${displayedOver})`}
              </span>
              {recentOverBalls.length === 0 ? (
                <span className="text-xs text-slate-400">Waiting for next delivery…</span>
              ) : (
                <ul className="flex flex-wrap items-center gap-2" aria-label={isCompletedOver ? 'Deliveries in previous over' : 'Deliveries in current over'}>
                  {recentOverBalls.map((b, idx) => {
                    const chip = getBallBadge(b);
                    const isLatest = idx === recentOverBalls.length - 1;
                    return (
                      <li
                        key={b.seq}
                        title={`${chip.title} — ${b.commentary}`}
                        className={`inline-flex h-10 min-w-10 items-center justify-center rounded-full border px-2.5 text-sm font-extrabold tabular-nums transition ${chip.cls} ${
                          isLatest ? 'ring-2 ring-emerald-400/70 ring-offset-2 ring-offset-[#06100c]' : ''
                        }`}
                      >
                        {chip.label}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })()}
      </div>
    </section>
  );
}
