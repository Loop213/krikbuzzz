import { useEffect, useState } from 'react';
import { Download, Play, Pause, RotateCcw, Plus, Trash2, AlertTriangle, Megaphone, Zap } from 'lucide-react';
import { adminApi } from '../../api/admin';
import { SvgBarChart } from './MiniCharts';

export function AnalyticsSection({ onToast }: { onToast: (msg: string, isErr?: boolean) => void }) {
  const [range, setRange] = useState<'today' | '7d' | '30d'>('today');
  const [data, setData] = useState<Record<string, any> | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async (r: string) => {
    setLoading(true);
    try {
      setData(await adminApi.getAnalytics(r));
    } catch (e: any) {
      onToast(e.message || 'Failed to load analytics', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(range);
  }, [range]);

  if (loading && !data) {
    return <div className="kb-card h-64 animate-pulse" aria-busy="true" />;
  }
  if (!data) return <div className="kb-card p-6 text-sm text-slate-400">No analytics data available.</div>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5 rounded-xl border border-[#1a3026] bg-[#06100c] p-1">
          {(['today', '7d', '30d'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`min-h-10 rounded-lg px-3.5 text-xs font-bold uppercase ${
                range === r ? 'bg-emerald-500 text-[#050d0a]' : 'text-slate-300 hover:text-white'
              }`}
            >
              {r === 'today' ? 'Today' : r}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void adminApi.downloadAnalyticsCsv(range).catch((e) => onToast(e.message, true))}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export CSV
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 tabular-nums">
        {[
          { label: 'Balls in range', value: data.totals.ballsInRange },
          { label: 'Chat messages', value: data.totals.chatInRange },
          { label: 'Predictions', value: data.totals.predictionsInRange },
          { label: 'Total users', value: data.totals.usersTotal },
          { label: 'Online WS fans', value: data.totals.onlineClientsNow },
        ].map((kpi) => (
          <div key={kpi.label} className="kb-card p-4">
            <div className="text-xs font-semibold text-slate-400">{kpi.label}</div>
            <div className="mt-1 text-2xl font-black text-white">{kpi.value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <SvgBarChart title="Balls per minute (last 60m)" data={data.charts.ballsPerMinute} color="#10b981" />
        <SvgBarChart title="Chat messages per minute (last 60m)" data={data.charts.chatPerMinute} color="#3b82f6" />
        <SvgBarChart title="Predictions per over" data={data.charts.predictionsPerOver} color="#a855f7" />
        <SvgBarChart title="New users per day (last 14d)" data={data.charts.newUsersPerDay} color="#22c55e" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="kb-card p-4 text-sm tabular-nums">
          <h3 className="font-bold text-white">Prediction Accuracy</h3>
          <dl className="mt-3 space-y-2 text-slate-300">
            <div className="flex justify-between"><dt>Exact bucket</dt><dd className="font-bold text-emerald-300">{data.predictions.exactPct}%</dd></div>
            <div className="flex justify-between"><dt>Adjacent bucket</dt><dd className="font-bold text-slate-100">{data.predictions.adjacentPct}%</dd></div>
            <div className="flex justify-between"><dt>Most picked</dt><dd className="font-bold text-white">{data.predictions.mostPickedBucket ?? '—'}</dd></div>
            <div className="flex justify-between"><dt>Points dist (0/3/10)</dt><dd>{data.predictions.pointsDistribution['0']}/{data.predictions.pointsDistribution['3']}/{data.predictions.pointsDistribution['10']}</dd></div>
          </dl>
        </div>

        <div className="kb-card p-4 text-sm tabular-nums">
          <h3 className="font-bold text-white">Chat Health</h3>
          <dl className="mt-3 space-y-2 text-slate-300">
            <div className="flex justify-between"><dt>Total approved</dt><dd className="font-bold text-white">{data.chatHealth.totalMessages}</dd></div>
            <div className="flex justify-between"><dt>Rejected %</dt><dd className="font-bold text-red-300">{data.chatHealth.blockedPct}%</dd></div>
            <div className="flex justify-between"><dt>Peak msgs/min</dt><dd className="font-bold text-white">{data.chatHealth.peakPerMinute}</dd></div>
          </dl>
          {data.chatHealth.topChatters?.length > 0 && (
            <div className="mt-3 border-t border-[#1a3026] pt-2 text-xs text-slate-400">
              Top: {data.chatHealth.topChatters.map((c: any) => `${c.name} (${c.count})`).join(', ')}
            </div>
          )}
        </div>

        <div className="kb-card p-4 text-sm tabular-nums">
          <h3 className="font-bold text-white">AI Usage (No keys shown)</h3>
          <dl className="mt-3 space-y-2 text-slate-300">
            <div className="flex justify-between"><dt>AI vs Template</dt><dd className="font-bold text-white">{data.aiUsage.aiCommentaryCount} / {data.aiUsage.templateCommentaryCount}</dd></div>
            <div className="flex justify-between"><dt>Ask questions</dt><dd className="font-bold text-white">{data.aiUsage.askQuestionsCount}</dd></div>
            <div className="flex justify-between"><dt>Refused %</dt><dd className="font-bold text-yellow-200">{data.aiUsage.askRefusedPct}%</dd></div>
            <div className="flex justify-between"><dt>Avg latency</dt><dd className="font-bold text-emerald-300">{data.aiUsage.avgAiLatencyMs !== null ? `${data.aiUsage.avgAiLatencyMs}ms` : '—'}</dd></div>
            <div className="flex justify-between"><dt>Calls (last min)</dt><dd>{data.aiUsage.callsLastMinute} / {data.aiUsage.maxCallsPerMinute}</dd></div>
          </dl>
        </div>
      </div>
    </div>
  );
}

export function BroadcastSection({
  isAdmin,
  onToast,
}: {
  isAdmin: boolean;
  onToast: (msg: string, isErr?: boolean) => void;
}) {
  const [announcements, setAnnouncements] = useState<Array<Record<string, any>>>([]);
  const [alerts, setAlerts] = useState<Array<Record<string, any>>>([]);
  const [maint, setMaint] = useState<{ enabled: boolean; message: string }>({ enabled: false, message: '' });
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [type, setType] = useState<'info' | 'warning' | 'success'>('info');
  const [expiryMinutes, setExpiryMinutes] = useState(30);
  const [scheduledFor, setScheduledFor] = useState('');

  const load = async () => {
    try {
      const [annRes, alertRes] = await Promise.all([adminApi.getAnnouncements(), adminApi.getAlerts()]);
      setAnnouncements(annRes.announcements);
      setAlerts(alertRes.alerts);
      if (isAdmin) {
        setMaint(await adminApi.getMaintenance());
      }
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const sendAnn = async () => {
    if (!title.trim() || !message.trim()) return;
    try {
      await adminApi.createAnnouncement({
        title: title.trim(),
        message: message.trim(),
        type,
        expiryMinutes,
        scheduledFor: scheduledFor || null,
      });
      setTitle('');
      setMessage('');
      setScheduledFor('');
      onToast(scheduledFor ? 'Announcement scheduled.' : 'Announcement broadcast to live fans!');
      void load();
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  const toggleMaint = async (next: boolean) => {
    try {
      const res = await adminApi.setMaintenance({ enabled: next, message: maint.message });
      setMaint(res);
      onToast(next ? 'Maintenance mode ENABLED (scores keep streaming).' : 'Maintenance mode disabled.');
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  return (
    <div className="space-y-5">
      {isAdmin && (
        <div className="kb-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="inline-flex items-center gap-2 text-base font-bold text-white">
                <AlertTriangle className="h-4 w-4 text-yellow-300" aria-hidden="true" />
                Maintenance Mode
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Pauses predictions &amp; chat with a banner while live scoreboard &amp; balls keep streaming.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void toggleMaint(!maint.enabled)}
              className={`min-h-11 rounded-xl px-4 text-xs font-bold ${
                maint.enabled
                  ? 'bg-red-500 text-white hover:bg-red-400'
                  : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
              }`}
            >
              {maint.enabled ? 'Maintenance ON (Turn OFF)' : 'Turn ON Maintenance'}
            </button>
          </div>
          <input
            type="text"
            value={maint.message}
            onChange={(e) => setMaint({ ...maint, message: e.target.value })}
            placeholder="Banner message shown to fans…"
            className="mt-3 min-h-11 w-full rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
          />
        </div>
      )}

      <div className="kb-card p-5">
        <h3 className="inline-flex items-center gap-2 text-base font-bold text-white">
          <Megaphone className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          Send Announcement Banner
        </h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <input
            type="text"
            placeholder="Title (e.g. Rain delay / Super Over!)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
          />
          <div className="flex gap-2">
            <select
              value={type}
              onChange={(e) => setType(e.target.value as any)}
              className="min-h-11 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
            >
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="success">Success</option>
            </select>
            <input
              type="number"
              min={1}
              max={1440}
              value={expiryMinutes}
              onChange={(e) => setExpiryMinutes(Number(e.target.value || 30))}
              title="Expiry minutes"
              className="min-h-11 w-24 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
            />
          </div>
          <input
            type="text"
            placeholder="Message body shown to all fans…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white sm:col-span-2"
          />
          <input
            type="datetime-local"
            value={scheduledFor}
            onChange={(e) => setScheduledFor(e.target.value)}
            className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-slate-200"
          />
          <button
            type="button"
            onClick={() => void sendAnn()}
            className="min-h-11 rounded-xl bg-emerald-500 px-4 text-sm font-bold text-[#050d0a] hover:bg-emerald-400"
          >
            {scheduledFor ? 'Schedule Announcement' : 'Broadcast Now'}
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="kb-card p-5">
          <h3 className="mb-3 text-sm font-bold text-white">Announcement History</h3>
          {announcements.length === 0 ? (
            <p className="text-xs text-slate-400">No announcements sent yet.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {announcements.map((a) => (
                <li key={a.id} className="rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-bold text-white">{a.title}</span>{' '}
                      <span className="rounded bg-[#12261e] px-1.5 py-0.5 text-[10px] uppercase text-emerald-300">
                        {a.status}
                      </span>
                      <p className="mt-1 text-slate-300">{a.message}</p>
                      <p className="mt-1 text-slate-500">
                        By {a.createdByEmail} · Clients: {a.clientCount}
                      </p>
                    </div>
                    {a.status !== 'cancelled' && (
                      <button
                        type="button"
                        onClick={() => void adminApi.cancelAnnouncement(a.id).then(load)}
                        className="rounded-lg border border-red-500/40 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/15"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kb-card p-5">
          <h3 className="mb-3 text-sm font-bold text-white">Admin Alerts</h3>
          {alerts.length === 0 ? (
            <p className="text-xs text-slate-400">No alerts right now.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {alerts.map((al) => (
                <li key={al.id} className={`rounded-xl border p-3 ${al.isRead ? 'border-[#1a3026] bg-[#06100c] opacity-65' : 'border-yellow-500/40 bg-yellow-500/10'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-white">{al.title}</div>
                      <p className="mt-0.5 text-slate-300">{al.message}</p>
                    </div>
                    {!al.isRead && (
                      <button
                        type="button"
                        onClick={() => void adminApi.readAlert(al.id).then(load)}
                        className="rounded-lg bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-300"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function TeamsMatchesSection({
  onToast,
  confirmAction,
}: {
  onToast: (msg: string, isErr?: boolean) => void;
  confirmAction: (title: string, message: string, fn: () => Promise<void>) => void;
}) {
  const [teams, setTeams] = useState<Array<Record<string, any>>>([]);
  const [matches, setMatches] = useState<Array<Record<string, any>>>([]);
  const [newMatchId, setNewMatchId] = useState('');
  const [newOvers, setNewOvers] = useState(10);

  const load = async () => {
    try {
      const [t, m] = await Promise.all([adminApi.getTeams(), adminApi.getMatches()]);
      setTeams(t.teams);
      setMatches(m.matches);
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const createMatch = async () => {
    if (!newMatchId.trim()) return;
    try {
      await adminApi.createMatch({ id: newMatchId.trim().toLowerCase(), oversLimit: newOvers, intervalMs: 3000 });
      setNewMatchId('');
      onToast('Match created!');
      void load();
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  return (
    <div className="space-y-5">
      <div className="kb-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-white">Teams &amp; Players</h3>
            <p className="text-xs text-slate-400">Edits apply from the next cycle (live innings never corrupted).</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void adminApi.exportTeams().catch((e) => onToast(e.message, true))}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#244335] px-3 text-xs font-semibold text-slate-200 hover:border-emerald-400"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export JSON
            </button>
            <button
              type="button"
              onClick={() =>
                confirmAction('Reset Teams to Default?', 'This queues default rosters for the next cycle on demo match.', async () => {
                  await adminApi.resetTeams();
                  onToast('Default teams queued for next cycle.');
                  await load();
                })
              }
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-yellow-500/40 px-3 text-xs font-semibold text-yellow-200 hover:bg-yellow-500/15"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Reset Default
            </button>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {teams.map((t) => (
            <div key={t.id} className="rounded-xl border border-[#1a3026] bg-[#06100c] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="h-3.5 w-3.5 rounded-full" style={{ backgroundColor: t.color }} aria-hidden="true" />
                  <span className="font-bold text-white">{t.name}</span>
                  <span className="rounded bg-[#12261e] px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">{t.shortName}</span>
                </div>
                {!t.isDefault && (
                  <button
                    type="button"
                    onClick={() =>
                      confirmAction('Delete team?', `Delete ${t.name}?`, async () => {
                        await adminApi.deleteTeam(t.id);
                        await load();
                      })
                    }
                    className="rounded p-1 text-red-300 hover:bg-red-500/15"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                {(t.players || []).map((p: any, idx: number) => (
                  <span key={idx} className="rounded-lg border border-[#1d362b] bg-[#0b1712] px-2 py-0.5">
                    {p.battingOrder}. {p.name} <span className="text-slate-500">({p.role})</span>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="kb-card p-5">
        <h3 className="mb-3 text-base font-bold text-white">Matches Manager</h3>
        <div className="mb-4 flex flex-wrap gap-2">
          <input
            type="text"
            value={newMatchId}
            onChange={(e) => setNewMatchId(e.target.value)}
            placeholder="New match id (e.g. finals-2026)"
            className="min-h-11 min-w-[200px] flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
          />
          <select
            value={newOvers}
            onChange={(e) => setNewOvers(Number(e.target.value))}
            className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
          >
            <option value={5}>5 overs</option>
            <option value={10}>10 overs</option>
            <option value={20}>20 overs</option>
          </select>
          <button
            type="button"
            onClick={() => void createMatch()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a] hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> Create Match
          </button>
        </div>

        <div className="space-y-2">
          {matches.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1a3026] bg-[#06100c] p-3.5 text-sm">
              <div>
                <div className="font-bold text-white">
                  {m.id} · {m.teamAShort} vs {m.teamBShort} ({m.oversLimit} ov)
                </div>
                <div className="text-xs text-slate-400 tabular-nums">
                  Cycle {m.currentCycle} · Inn {m.currentInnings} · Seq #{m.lastSeq} · Scenario: {m.scenario}
                  {m.hasPendingTeams && <span className="ml-2 text-yellow-200">(Pending team edit next cycle)</span>}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {m.simulator?.running ? (
                  <button
                    type="button"
                    onClick={() => void adminApi.pauseMatch(m.id).then(load)}
                    className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-yellow-500/40 px-3 text-xs font-semibold text-yellow-200"
                  >
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" /> Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void adminApi.startMatch(m.id).then(load)}
                    className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-emerald-500 px-3 text-xs font-bold text-[#050d0a]"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" /> Start
                  </button>
                )}
                {m.id !== 'demo' && !m.isArchived && (
                  <button
                    type="button"
                    onClick={() =>
                      confirmAction('Archive match?', `Archive match ${m.id}?`, async () => {
                        await adminApi.archiveMatch(m.id);
                        await load();
                      })
                    }
                    className="min-h-10 rounded-xl border border-red-500/40 px-3 text-xs text-red-300"
                  >
                    Archive
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SimulatorSection({ onToast }: { onToast: (msg: string, isErr?: boolean) => void }) {
  const [presets, setPresets] = useState<Array<Record<string, any>>>([]);
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [loadClients, setLoadClients] = useState(25);
  const [loadResult, setLoadResult] = useState<Record<string, any> | null>(null);
  const [runningLoad, setRunningLoad] = useState(false);

  useEffect(() => {
    adminApi
      .getPresets()
      .then((res) => {
        setPresets(res.presets);
        setWeights(res.defaultWeights);
      })
      .catch((e) => onToast(e.message, true));
  }, []);

  const applyScenario = async (key: string) => {
    try {
      const res = await adminApi.setScenario('demo', key);
      setWeights(res.weights);
      onToast(`Scenario "${key}" applied (audit-logged).`);
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  const saveWeights = async (reset = false) => {
    try {
      const res = await adminApi.setProbabilities('demo', weights, reset);
      setWeights(res.weights);
      onToast(reset ? 'Probabilities reset to default.' : 'Custom weights saved (applies next ball).');
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  const runLoad = async () => {
    setRunningLoad(true);
    try {
      const res = await adminApi.runLoadTest('demo', loadClients);
      setLoadResult(res);
      onToast(`Load test complete: ${res.receivedWithin1s}/${res.clientsRequested} < 1s`);
    } catch (e: any) {
      onToast(e.message, true);
    } finally {
      setRunningLoad(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="kb-card p-5">
        <h3 className="text-base font-bold text-white">Scenario Presets</h3>
        <p className="mt-0.5 text-xs text-slate-400">All scenario changes apply from next ball and are audit-logged.</p>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => void applyScenario(p.key)}
              className="rounded-xl border border-[#244335] bg-[#06100c] p-3.5 text-left transition hover:border-emerald-400 hover:bg-emerald-500/10"
            >
              <div className="font-bold text-white">{p.label}</div>
              <p className="mt-1 text-xs text-slate-400">{p.description}</p>
            </button>
          ))}
        </div>
      </div>

      <div className="kb-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-white">Outcome Weights Editor</h3>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void saveWeights(true)}
              className="min-h-10 rounded-xl border border-[#244335] px-3 text-xs font-semibold text-slate-200"
            >
              Reset Default
            </button>
            <button
              type="button"
              onClick={() => void saveWeights(false)}
              className="min-h-10 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]"
            >
              Save Weights
            </button>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5 lg:grid-cols-9">
          {Object.entries(weights).map(([k, v]) => (
            <label key={k} className="rounded-xl border border-[#1a3026] bg-[#06100c] p-2.5 text-xs">
              <span className="block font-bold uppercase text-slate-300">{k}</span>
              <input
                type="number"
                min={0}
                step={0.5}
                value={v}
                onChange={(e) => setWeights({ ...weights, [k]: Number(e.target.value) })}
                className="mt-1 w-full rounded bg-[#0b1712] px-2 py-1 text-sm font-bold text-white tabular-nums"
              />
            </label>
          ))}
        </div>
      </div>

      <div className="kb-card p-5">
        <h3 className="inline-flex items-center gap-2 text-base font-bold text-white">
          <Zap className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          WebSocket Load Test Helper (Max 50 clients · 1/min)
        </h3>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input
            type="number"
            min={1}
            max={50}
            value={loadClients}
            onChange={(e) => setLoadClients(Math.min(50, Math.max(1, Number(e.target.value || 10))))}
            className="min-h-11 w-24 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm font-bold text-white"
          />
          <button
            type="button"
            disabled={runningLoad}
            onClick={() => void runLoad()}
            className="min-h-11 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a] disabled:opacity-50"
          >
            {runningLoad ? 'Running test…' : `Run ${loadClients}-client test`}
          </button>
          {loadResult && (
            <span className="rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-3 py-2 text-xs text-emerald-200 tabular-nums">
              {loadResult.receivedWithin1s}/{loadResult.clientsRequested} received &lt;1s (max {loadResult.maxLatencyMs ?? '—'}ms)
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
