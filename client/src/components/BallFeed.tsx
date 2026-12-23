import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Pause, Play, Radio } from 'lucide-react';
import type { BallMessage } from '../types';
import { getBallBadge } from './Scoreboard';

interface BallFeedProps {
  balls: BallMessage[];
  loading: boolean;
}

export function BallFeed({ balls, loading }: BallFeedProps) {
  const [autoScroll, setAutoScroll] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const latestSeqRef = useRef<number>(0);

  const latestFirst = [...balls].sort((a, b) => b.seq - a.seq);
  const newestSeq = latestFirst[0]?.seq ?? 0;

  useEffect(() => {
    if (newestSeq > latestSeqRef.current) {
      latestSeqRef.current = newestSeq;
      if (autoScroll && scrollRef.current) {
        scrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  }, [newestSeq, autoScroll]);

  // Automatically pause auto-scroll if user manually scrolls down to read older deliveries
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollTop > 48 && autoScroll) {
      setAutoScroll(false);
    }
  };

  return (
    <section className="kb-card min-w-0 p-4 sm:p-5" aria-label="Ball by ball commentary">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
            <Radio className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Ball-by-ball Commentary
          </h2>
          <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
            {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'} loaded · Latest first
          </p>
        </div>

        <button
          type="button"
          aria-pressed={autoScroll}
          onClick={() => {
            const next = !autoScroll;
            setAutoScroll(next);
            if (next && scrollRef.current) {
              scrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
            }
          }}
          className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold transition ${
            autoScroll
              ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
              : 'border-[#244335] bg-[#06100c] text-slate-300 hover:border-emerald-500/40'
          }`}
        >
          {autoScroll ? (
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          Auto-scroll {autoScroll ? 'ON' : 'OFF'}
        </button>
      </div>

      {loading && balls.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-[72px] animate-pulse rounded-xl bg-[#12261e]" />
          ))}
        </div>
      ) : latestFirst.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#244335] bg-[#06100c]/70 px-4 py-12 text-center text-sm text-slate-400">
          No balls yet. Live commentary will stream in as soon as the next ball is bowled.
        </div>
      ) : (
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="kb-scroll max-h-[500px] overflow-y-auto pr-1"
        >
          <ol className="space-y-2.5" aria-label="Ball by ball updates">
            {latestFirst.map((ball, idx) => {
              const badge = getBallBadge(ball);
              const isLatest = idx === 0;
              return (
                <li
                  key={ball.seq}
                  className={`flex items-start gap-3.5 rounded-xl border p-3.5 transition ${
                    isLatest ? 'animate-ball-enter ' : ''
                  }${
                    ball.wicket
                      ? 'border-red-500/45 bg-red-500/10'
                      : ball.batRuns === 6
                        ? 'border-purple-500/40 bg-purple-500/10'
                        : ball.batRuns === 4
                          ? 'border-blue-500/40 bg-blue-500/10'
                          : ball.extraType
                            ? 'border-yellow-500/35 bg-yellow-500/[0.06]'
                            : 'border-[#162b22] bg-[#07120e]'
                  }`}
                >
                  <div className="flex w-12 shrink-0 flex-col items-center gap-1 pt-0.5 tabular-nums">
                    <span className="text-[11px] font-bold text-slate-400">{ball.oversCompleted}</span>
                    <span
                      className={`inline-flex h-8 min-w-8 items-center justify-center rounded-full border px-2 text-xs font-extrabold ${badge.cls}`}
                      title={badge.title}
                    >
                      {badge.label}
                    </span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 tabular-nums">
                      <span className="font-bold text-slate-200">
                        {ball.bowler} to {ball.batsman}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-slate-300">
                        {ball.totalRuns}/{ball.totalWickets}
                      </span>
                      {isLatest && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                          Latest
                        </span>
                      )}
                      <span className="ml-auto font-mono text-[11px] text-slate-500">#{ball.seq}</span>
                    </div>
                    <p className="mt-1 text-sm leading-relaxed text-slate-100">{ball.commentary}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {!autoScroll && latestFirst.length > 3 && (
        <button
          type="button"
          onClick={() => {
            setAutoScroll(true);
            scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20"
        >
          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
          Jump to latest ball &amp; resume auto-scroll
        </button>
      )}
    </section>
  );
}
