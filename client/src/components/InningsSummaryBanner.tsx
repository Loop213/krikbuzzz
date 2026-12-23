import { Sparkles } from 'lucide-react';
import type { InningsSummary } from '../types';

interface InningsSummaryBannerProps {
  summaries: InningsSummary[];
}

export function InningsSummaryBanner({ summaries }: InningsSummaryBannerProps) {
  if (summaries.length === 0) return null;
  const latest = summaries[summaries.length - 1];

  return (
    <section
      className="kb-card border-emerald-500/35 bg-gradient-to-r from-emerald-500/10 via-[#0b1712] to-[#0b1712] p-5"
      aria-label="Innings summary"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-sm font-bold text-emerald-300">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Innings {latest.innings} Summary · {latest.battingTeam}
        </h2>
        <span className="text-xs font-bold text-slate-200 tabular-nums">
          {latest.totalRuns}/{latest.totalWickets} ({latest.oversCompleted} ov)
        </span>
      </div>
      <ul className="mt-2.5 space-y-1.5 text-sm text-slate-200">
        {latest.highlights.map((item, idx) => (
          <li key={idx} className="flex items-start gap-2">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
