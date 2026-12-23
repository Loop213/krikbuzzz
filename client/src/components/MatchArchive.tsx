import { useEffect, useState } from 'react';
import { ArrowLeft, Calendar, History, MapPin, Search, Trophy, User } from 'lucide-react';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

interface ArchiveMeta {
  totalMatches: number;
  totalBalls: number;
  dateRange: { from: string | null; to: string | null };
  competitions: Array<{ name: string; matches: number }>;
  basedOn: string;
  attribution: string;
}

interface ArchiveMatch {
  id: string;
  sourceId: string;
  date: string;
  venue: string;
  city: string | null;
  team1: string;
  team2: string;
  competition: string;
  winner: string | null;
  resultText: string;
  playerOfMatch: string | null;
  innings: Array<{ inningsNumber: number; team: string; totalRuns: number; totalWickets: number; totalOvers: string }>;
}

export function MatchArchive({ onClose }: { onClose: () => void }) {
  const [meta, setMeta] = useState<ArchiveMeta | null>(null);
  const [matches, setMatches] = useState<ArchiveMatch[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [competition, setCompetition] = useState('');
  const [team, setTeam] = useState('');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Match detail state
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [scorecard, setScorecard] = useState<any>(null);
  const [balls, setBalls] = useState<any[]>([]);
  const [ballsInnings, setBallsInnings] = useState<number>(1);
  const [ballsPage, setBallsPage] = useState(1);
  const [ballsTotalPages, setBallsTotalPages] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);

  // Player search state
  const [playerQuery, setPlayerQuery] = useState('');
  const [playerResults, setPlayerResults] = useState<any[]>([]);
  const [playerStats, setPlayerStats] = useState<any>(null);

  const fetchList = async (p = page) => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ page: String(p), limit: '12' });
      if (competition) qs.set('competition', competition);
      if (team) qs.set('team', team);
      if (search) qs.set('search', search);
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);

      const [mResp, metaResp] = await Promise.all([
        fetch(`${API_BASE}/api/history/matches?${qs.toString()}`),
        fetch(`${API_BASE}/api/history/meta`),
      ]);
      if (!mResp.ok) throw new Error('Failed to load archive matches');
      const mData = await mResp.json();
      setMatches(mData.matches || []);
      setTotal(mData.total || 0);
      setTotalPages(mData.totalPages || 1);
      if (metaResp.ok) setMeta(await metaResp.json());
    } catch (e: any) {
      setError(e.message || 'Unable to load match archive.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchList(page);
  }, [page]);

  const openMatch = async (id: string) => {
    setSelectedMatchId(id);
    setDetailLoading(true);
    setBallsInnings(1);
    setBallsPage(1);
    try {
      const [scResp, bResp] = await Promise.all([
        fetch(`${API_BASE}/api/history/matches/${id}/scorecard`),
        fetch(`${API_BASE}/api/history/matches/${id}/balls?innings=1&page=1&limit=36`),
      ]);
      setScorecard(await scResp.json());
      const bData = await bResp.json();
      setBalls(bData.balls || []);
      setBallsTotalPages(bData.totalPages || 1);
    } catch {
      setScorecard(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const loadBalls = async (matchId: string, inn: number, p: number) => {
    const resp = await fetch(`${API_BASE}/api/history/matches/${matchId}/balls?innings=${inn}&page=${p}&limit=36`);
    const data = await resp.json();
    setBalls(data.balls || []);
    setBallsTotalPages(data.totalPages || 1);
    setBallsInnings(inn);
    setBallsPage(p);
  };

  const runPlayerSearch = async () => {
    if (!playerQuery.trim()) return;
    setPlayerStats(null);
    const resp = await fetch(`${API_BASE}/api/history/players/search?q=${encodeURIComponent(playerQuery.trim())}`);
    const data = await resp.json();
    setPlayerResults(data.players || []);
  };

  const loadPlayerStats = async (name: string) => {
    const resp = await fetch(`${API_BASE}/api/history/players/${encodeURIComponent(name)}/stats`);
    if (resp.ok) setPlayerStats(await resp.json());
  };

  return (
    <div className="min-h-dvh bg-[#050d0a] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-[#1a3026] bg-[#050d0a]/95 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1800px] flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-6">
          <div className="flex items-center gap-3">
            <History className="h-6 w-6 text-emerald-400" aria-hidden="true" />
            <div>
              <h1 className="text-lg font-extrabold text-white">
                Match <span className="text-emerald-400">Archive</span>
              </h1>
              <p className="text-xs text-slate-400">
                {meta ? `${meta.totalMatches} matches · ${meta.totalBalls.toLocaleString()} deliveries` : 'Historical Cricsheet Archive'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a] hover:bg-emerald-400"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Live Match
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1800px] space-y-5 px-4 py-5 md:px-6">
        {/* Player Search Card */}
        <section className="kb-card p-4 sm:p-5" aria-label="Historical player stats search">
          <div className="flex flex-wrap items-center gap-2">
            <User className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">Player Stats Lookup</h2>
            <span className="text-xs text-slate-400">(Scoped to imported Cricsheet slice)</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <label htmlFor="archive-player-search" className="visually-hidden">Search player name</label>
            <input
              id="archive-player-search"
              type="text"
              value={playerQuery}
              onChange={(e) => setPlayerQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runPlayerSearch()}
              placeholder="Search player (e.g. Kohli, Bumrah, Sharma)…"
              className="min-h-11 min-w-[200px] flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
            />
            <button
              type="button"
              onClick={() => void runPlayerSearch()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]"
            >
              <Search className="h-4 w-4" aria-hidden="true" /> Search Player
            </button>
          </div>
          {playerResults.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {playerResults.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => void loadPlayerStats(p.name)}
                  className="min-h-9 rounded-full border border-[#244335] bg-[#06100c] px-3 text-xs text-slate-200 hover:border-emerald-400"
                >
                  {p.name} · <span className="text-emerald-300">{p.runs}r</span> / <span className="text-red-300">{p.wickets}w</span>
                </button>
              ))}
            </div>
          )}
          {playerStats && (
            <div className="mt-4 rounded-xl border border-emerald-500/35 bg-[#06100c] p-4 text-sm tabular-nums">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-base font-extrabold text-white">{playerStats.name}</h3>
                <span className="text-[11px] text-slate-400">Scope: {playerStats.basedOn}</span>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <div className="text-xs font-bold uppercase text-emerald-300">Batting</div>
                  <p className="mt-1 text-slate-200">
                    {playerStats.batting.runs} runs ({playerStats.batting.ballsFaced}b) · SR {playerStats.batting.strikeRate} · HS {playerStats.batting.highest}
                  </p>
                  <p className="text-xs text-slate-400">
                    Matches {playerStats.batting.matches} · Avg {playerStats.batting.average ?? '—'} · 50s/100s: {playerStats.batting.fifties}/{playerStats.batting.hundreds} · 4s/6s: {playerStats.batting.fours}/{playerStats.batting.sixes}
                  </p>
                </div>
                <div>
                  <div className="text-xs font-bold uppercase text-red-300">Bowling</div>
                  <p className="mt-1 text-slate-200">
                    {playerStats.bowling.wickets} wkts · Best {playerStats.bowling.bestFigures} · Econ {playerStats.bowling.economy}
                  </p>
                  <p className="text-xs text-slate-400">
                    {playerStats.bowling.overs} ov · {playerStats.bowling.runsConceded} runs conceded
                  </p>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Match Detail View */}
        {selectedMatchId && (
          <section className="kb-card p-5" aria-label="Historical match scorecard">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSelectedMatchId(null)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#244335] px-3 text-xs font-bold text-slate-200 hover:border-emerald-400"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back to matches
              </button>
              <span className="text-xs text-slate-400">Read-only Cricsheet archive record</span>
            </div>

            {detailLoading || !scorecard ? (
              <div className="h-48 animate-pulse rounded-xl bg-[#12261e]" aria-busy="true" />
            ) : (
              <div className="space-y-5">
                <div>
                  <h2 className="text-xl font-extrabold text-white">
                    {scorecard.match.team1} vs {scorecard.match.team2}
                  </h2>
                  <p className="mt-1 text-sm font-semibold text-emerald-300">{scorecard.match.resultText}</p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {scorecard.match.competition} · {scorecard.match.venue} · {String(scorecard.match.date).slice(0, 10)}
                    {scorecard.match.playerOfMatch && ` · POTM: ${scorecard.match.playerOfMatch}`}
                  </p>
                </div>

                {scorecard.innings.map((inn: any) => (
                  <div key={inn.inningsNumber} className="rounded-xl border border-[#1a3026] bg-[#06100c] p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-bold text-white">
                        Innings {inn.inningsNumber}: {inn.team}
                      </h3>
                      <span className="text-sm font-extrabold text-emerald-300 tabular-nums">
                        {inn.totalRuns}/{inn.totalWickets} ({inn.totalOvers} ov)
                      </span>
                    </div>
                    <div className="grid gap-4 lg:grid-cols-2">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs tabular-nums">
                          <thead className="border-b border-[#1a3026] text-slate-400">
                            <tr><th className="py-1.5">Batter</th><th className="text-right">R</th><th className="text-right">B</th><th className="text-right">4/6</th><th className="text-right">SR</th></tr>
                          </thead>
                          <tbody className="divide-y divide-[#13261e]">
                            {inn.batting.map((b: any) => (
                              <tr key={b.name}>
                                <td className="py-1.5 pr-2"><strong className="text-slate-100">{b.name}</strong><span className="block text-[10px] text-slate-400">{b.dismissal}</span></td>
                                <td className="text-right font-bold text-white">{b.runs}</td>
                                <td className="text-right text-slate-300">{b.balls}</td>
                                <td className="text-right text-slate-300">{b.fours}/{b.sixes}</td>
                                <td className="text-right text-slate-300">{b.strikeRate}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs tabular-nums">
                          <thead className="border-b border-[#1a3026] text-slate-400">
                            <tr><th className="py-1.5">Bowler</th><th className="text-right">O</th><th className="text-right">R</th><th className="text-right">W</th><th className="text-right">Econ</th></tr>
                          </thead>
                          <tbody className="divide-y divide-[#13261e]">
                            {inn.bowling.map((bw: any) => (
                              <tr key={bw.name}>
                                <td className="py-1.5 pr-2 font-semibold text-slate-100">{bw.name}</td>
                                <td className="text-right text-slate-300">{bw.overs}</td>
                                <td className="text-right text-slate-300">{bw.runs}</td>
                                <td className="text-right font-bold text-red-300">{bw.wickets}</td>
                                <td className="text-right text-slate-300">{bw.economy}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                ))}

                {/* Ball-by-ball paginated */}
                <div className="rounded-xl border border-[#1a3026] bg-[#06100c] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-white">Ball-by-ball</h3>
                    <div className="flex gap-1.5">
                      {scorecard.innings.map((inn: any) => (
                        <button
                          key={inn.inningsNumber}
                          type="button"
                          onClick={() => void loadBalls(selectedMatchId, inn.inningsNumber, 1)}
                          className={`min-h-9 rounded-lg px-3 text-xs font-bold ${
                            ballsInnings === inn.inningsNumber ? 'bg-emerald-500 text-[#050d0a]' : 'border border-[#244335] text-slate-300'
                          }`}
                        >
                          Inn {inn.inningsNumber}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-xs tabular-nums">
                    {balls.map((b: any) => (
                      <div key={b.id} className="rounded-lg border border-[#162b22] bg-[#0b1712] px-3 py-2">
                        <span className="font-mono font-bold text-emerald-300">{b.over - 1}.{b.ball}</span>{' '}
                        <strong className="text-white">{b.bowler} to {b.batter}</strong>:{' '}
                        <span className={b.wicketKind ? 'font-bold text-red-300' : b.runsBatter === 6 ? 'font-bold text-purple-300' : b.runsBatter === 4 ? 'font-bold text-blue-300' : 'text-slate-300'}>
                          {b.wicketKind ? `OUT (${b.wicketKind})` : `${b.runsTotal} run${b.runsTotal === 1 ? '' : 's'}`}
                        </span>
                      </div>
                    ))}
                  </div>
                  {ballsTotalPages > 1 && (
                    <div className="mt-3 flex items-center justify-center gap-2 text-xs">
                      <button type="button" disabled={ballsPage <= 1} onClick={() => void loadBalls(selectedMatchId, ballsInnings, ballsPage - 1)} className="min-h-9 rounded-lg border border-[#244335] px-3 disabled:opacity-40">Prev</button>
                      <span className="text-slate-400">Page {ballsPage} / {ballsTotalPages}</span>
                      <button type="button" disabled={ballsPage >= ballsTotalPages} onClick={() => void loadBalls(selectedMatchId, ballsInnings, ballsPage + 1)} className="min-h-9 rounded-lg border border-[#244335] px-3 disabled:opacity-40">Next</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Filters + Match Cards */}
        {!selectedMatchId && (
          <section className="space-y-4">
            <div className="kb-card grid gap-2.5 p-4 sm:grid-cols-2 lg:grid-cols-6">
              <select
                value={competition}
                onChange={(e) => setCompetition(e.target.value)}
                aria-label="Filter by competition"
                className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
              >
                <option value="">All competitions</option>
                {(meta?.competitions || []).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name} ({c.matches})
                  </option>
                ))}
              </select>
              <input type="text" value={team} onChange={(e) => setTeam(e.target.value)} placeholder="Team filter" className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white" />
              <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search venue / result" className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white" />
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} aria-label="From date" className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-slate-200" />
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} aria-label="To date" className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-slate-200" />
              <button
                type="button"
                onClick={() => {
                  setPage(1);
                  void fetchList(1);
                }}
                className="min-h-11 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]"
              >
                Apply Filters
              </button>
            </div>

            {error && (
              <div role="alert" className="rounded-xl border border-red-500/45 bg-red-500/12 px-4 py-3 text-sm text-red-200">
                {error}
                <button type="button" onClick={() => void fetchList(page)} className="ml-3 underline">Retry</button>
              </div>
            )}

            {loading ? (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" aria-busy="true">
                {[1, 2, 3, 4, 5, 6].map((i) => <div key={i} className="kb-card h-36 animate-pulse" />)}
              </div>
            ) : matches.length === 0 ? (
              <div className="kb-card p-10 text-center text-sm text-slate-400">
                No historical matches imported yet — run <code className="rounded bg-[#06100c] px-2 py-1 text-emerald-300">npm run import:cricsheet</code>
              </div>
            ) : (
              <>
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {matches.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => void openMatch(m.id)}
                      className="kb-card flex flex-col justify-between p-4 text-left transition hover:border-emerald-400"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1 truncate font-semibold text-emerald-300">
                            <Trophy className="h-3 w-3 shrink-0" aria-hidden="true" /> {m.competition}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                            <Calendar className="h-3 w-3" aria-hidden="true" /> {String(m.date).slice(0, 10)}
                          </span>
                        </div>
                        <h3 className="mt-2 text-base font-extrabold text-white">
                          {m.team1} <span className="font-normal text-slate-400">vs</span> {m.team2}
                        </h3>
                        <div className="mt-2 space-y-1 text-xs tabular-nums text-slate-300">
                          {m.innings.slice(0, 2).map((inn) => (
                            <div key={inn.inningsNumber} className="flex justify-between">
                              <span className="truncate">{inn.team}</span>
                              <strong className="text-white">{inn.totalRuns}/{inn.totalWickets} ({inn.totalOvers})</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="mt-3 border-t border-[#1a3026] pt-2.5 text-xs">
                        <p className="font-semibold text-emerald-300">{m.resultText}</p>
                        <p className="mt-0.5 flex items-center gap-1 truncate text-slate-400">
                          <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" /> {m.venue}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <span>Showing page {page} of {totalPages} ({total} matches)</span>
                  <div className="flex gap-2">
                    <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="min-h-10 rounded-xl border border-[#244335] px-4 font-bold text-slate-200 disabled:opacity-40">Previous</button>
                    <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="min-h-10 rounded-xl border border-[#244335] px-4 font-bold text-slate-200 disabled:opacity-40">Next</button>
                  </div>
                </div>
              </>
            )}
          </section>
        )}
      </main>

      <footer className="mt-6 border-t border-[#1a3026] bg-[#050d0a] px-4 py-5 text-center text-xs text-slate-400">
        Historical data: Cricsheet.org (ODC-BY) · Krikbuzz Live Match Archive
      </footer>
    </div>
  );
}
