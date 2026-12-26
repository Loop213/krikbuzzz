import { useEffect, useState } from 'react';
import { Download, ThumbsDown, ThumbsUp, Trash2, Shield, Pin } from 'lucide-react';
import { adminApi } from '../../api/admin';

export function UsersSection({
  onToast,
  confirmAction,
}: {
  onToast: (msg: string, isErr?: boolean) => void;
  confirmAction: (title: string, message: string, fn: () => Promise<void>) => void;
}) {
  const [users, setUsers] = useState<Array<Record<string, any>>>([]);
  const [flags, setFlags] = useState<Array<Record<string, any>>>([]);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<Record<string, any> | null>(null);

  const load = async (query = q) => {
    try {
      const [u, f] = await Promise.all([adminApi.getUsers(query), adminApi.getFlags()]);
      setUsers(u.users);
      setFlags(f.flags);
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  useEffect(() => {
    void load('');
  }, []);

  const toggleSelect = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-5">
      <div className="kb-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load(q)}
            placeholder="Search user name or email…"
            className="min-h-11 min-w-[200px] flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
          />
          <button
            type="button"
            onClick={() => void load(q)}
            className="min-h-11 rounded-xl border border-[#244335] px-4 text-xs font-bold text-slate-200"
          >
            Search
          </button>
          {selected.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  confirmAction('Bulk Ban Users?', `Ban ${selected.length} selected users?`, async () => {
                    await adminApi.bulkUsers(selected, 'ban', 'Bulk moderation');
                    setSelected([]);
                    await load();
                  })
                }
                className="min-h-11 rounded-xl bg-red-500 px-3 text-xs font-bold text-white"
              >
                Ban ({selected.length})
              </button>
              <button
                type="button"
                onClick={() =>
                  void adminApi.bulkUsers(selected, 'unban').then(() => {
                    setSelected([]);
                    void load();
                  })
                }
                className="min-h-11 rounded-xl bg-emerald-500/20 px-3 text-xs font-bold text-emerald-300"
              >
                Unban
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-xs tabular-nums">
            <thead className="border-b border-[#1a3026] uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-2">Sel</th>
                <th className="py-2 pr-2">Name / Email</th>
                <th className="py-2 pr-2">Role</th>
                <th className="py-2 pr-2">Status</th>
                <th className="py-2 pr-2">Activity</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#13261e]">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="py-2.5 pr-2">
                    <input
                      type="checkbox"
                      checked={selected.includes(u.id)}
                      onChange={() => toggleSelect(u.id)}
                      aria-label={`Select ${u.email}`}
                    />
                  </td>
                  <td className="py-2.5 pr-2">
                    <button
                      type="button"
                      onClick={() => void adminApi.getUserDetail(u.id).then((r) => setDetail(r.user))}
                      className="text-left font-bold text-white hover:text-emerald-300"
                    >
                      {u.name}
                    </button>
                    <div className="text-slate-400">{u.email}</div>
                  </td>
                  <td className="py-2.5 pr-2">
                    <select
                      value={u.role}
                      onChange={(e) =>
                        void adminApi
                          .updateUser(u.id, { role: e.target.value })
                          .then(() => {
                            onToast('Role updated.');
                            void load();
                          })
                          .catch((err) => onToast(err.message, true))
                      }
                      className="rounded-lg border border-[#244335] bg-[#06100c] px-2 py-1 text-xs text-white"
                    >
                      <option value="fan">fan</option>
                      <option value="moderator">moderator</option>
                      <option value="admin">admin</option>
                      <option value="super_admin">super_admin</option>
                    </select>
                  </td>
                  <td className="py-2.5 pr-2">
                    {u.isBanned ? (
                      <span className="rounded bg-red-500/20 px-2 py-0.5 font-bold text-red-300">Banned</span>
                    ) : (
                      <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">Active</span>
                    )}
                  </td>
                  <td className="py-2.5 pr-2 text-slate-300">
                    P:{u._count?.predictions ?? 0} · C:{u._count?.chatMessages ?? 0}
                  </td>
                  <td className="py-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void adminApi
                            .forceLogoutUser(u.id)
                            .then(() => onToast(`Force logged out ${u.name}.`))
                            .catch((e) => onToast(e.message, true))
                        }
                        className="rounded-lg border border-yellow-500/40 px-2 py-1 text-[11px] text-yellow-200"
                      >
                        Force Logout
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void adminApi
                            .updateUser(u.id, { isBanned: !u.isBanned })
                            .then(() => load())
                            .catch((e) => onToast(e.message, true))
                        }
                        className="rounded-lg border border-red-500/40 px-2 py-1 text-[11px] text-red-300"
                      >
                        {u.isBanned ? 'Unban' : 'Ban'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div className="kb-card p-5 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">User Detail: {detail.name} ({detail.email})</h3>
            <button type="button" onClick={() => setDetail(null)} className="text-slate-400 hover:text-white">Close</button>
          </div>
          <p className="text-slate-300">
            Total points: <strong className="text-emerald-300">{detail.totalPoints}</strong> · Last IP: {detail.lastLoginIp || '—'} · Token version: {detail.tokenVersion} · Active sessions: {(detail.sessions || []).filter((s: any) => !s.revoked).length}
          </p>
        </div>
      )}

      <div className="kb-card p-5">
        <h3 className="mb-2 inline-flex items-center gap-2 text-sm font-bold text-white">
          <Shield className="h-4 w-4 text-yellow-300" aria-hidden="true" />
          Suspicious Activity Flags ({flags.length})
        </h3>
        {flags.length === 0 ? (
          <p className="text-xs text-slate-400">No active suspicious flags.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {flags.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-2 rounded-xl border border-yellow-500/35 bg-yellow-500/10 p-3">
                <div>
                  <span className="font-bold text-white">{f.user?.name} ({f.user?.email})</span>: {f.reason}
                </div>
                <button
                  type="button"
                  onClick={() => void adminApi.clearFlag(f.id).then(() => load())}
                  className="rounded-lg bg-emerald-500/20 px-2.5 py-1 font-semibold text-emerald-300"
                >
                  Clear
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function ModerationSection({ onToast }: { onToast: (msg: string, isErr?: boolean) => void }) {
  const [settings, setSettings] = useState<Record<string, any> | null>(null);
  const [queue, setQueue] = useState<Array<Record<string, any>>>([]);
  const [messages, setMessages] = useState<Array<Record<string, any>>>([]);
  const [reports, setReports] = useState<Array<Record<string, any>>>([]);
  const [pollHistory, setPollHistory] = useState<Array<Record<string, any>>>([]);
  const [testText, setTestText] = useState('');
  const [testRes, setTestRes] = useState<Record<string, any> | null>(null);
  const [wordsStr, setWordsStr] = useState('');

  const load = async () => {
    try {
      const [s, q, m, r, p] = await Promise.all([
        adminApi.getModSettings(),
        adminApi.getModQueue(),
        adminApi.getChatMessages('demo'),
        adminApi.getChatReports('open'),
        adminApi.getPollHistory('demo'),
      ]);
      setSettings(s);
      setWordsStr((s.blocklistWords || []).join(', '));
      setQueue(q.items);
      setMessages(m.messages);
      setReports(r.reports);
      setPollHistory(p.polls);
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (!settings) return <div className="kb-card h-48 animate-pulse" />;

  return (
    <div className="space-y-5">
      <div className="kb-card p-5">
        <h3 className="mb-3 text-base font-bold text-white">Auto-Moderation Rules &amp; Slow Mode</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <label className="flex items-center gap-2 rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
            <input type="checkbox" checked={Boolean(settings.blockLinks)} onChange={(e) => setSettings({ ...settings, blockLinks: e.target.checked })} />
            Block links
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
            <input type="checkbox" checked={Boolean(settings.detectRepeatSpam)} onChange={(e) => setSettings({ ...settings, detectRepeatSpam: e.target.checked })} />
            Detect repeat spam
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
            <input type="checkbox" checked={Boolean(settings.detectCapsSpam)} onChange={(e) => setSettings({ ...settings, detectCapsSpam: e.target.checked })} />
            Detect CAPS spam
          </label>
          <select
            value={settings.strictness || 'balanced'}
            onChange={(e) => setSettings({ ...settings, strictness: e.target.value })}
            className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-white"
          >
            <option value="strict">Strict</option>
            <option value="balanced">Balanced</option>
            <option value="lenient">Lenient</option>
          </select>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <input
            type="text"
            value={wordsStr}
            onChange={(e) => setWordsStr(e.target.value)}
            placeholder="Custom blocked words (comma separated)"
            className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white sm:col-span-2"
          />
          <button
            type="button"
            onClick={() =>
              void adminApi
                .updateModSettings({
                  ...settings,
                  blocklistWords: wordsStr.split(',').map((w) => w.trim()).filter(Boolean),
                })
                .then(() => onToast('Moderation settings saved.'))
                .catch((e) => onToast(e.message, true))
            }
            className="min-h-11 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]"
          >
            Save Rules
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[#1a3026] pt-3 text-xs">
          <span className="font-bold text-slate-300">Slow Mode (sec, 0 = off):</span>
          <input
            type="number"
            min={0}
            max={300}
            value={settings.slowModeSeconds || 0}
            onChange={(e) => setSettings({ ...settings, slowModeSeconds: Number(e.target.value || 0) })}
            className="min-h-10 w-24 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm font-bold text-white"
          />
          <button
            type="button"
            onClick={() =>
              void adminApi
                .setSlowMode('demo', settings.slowModeSeconds || 0)
                .then(() => onToast(`Slow mode set to ${settings.slowModeSeconds || 0}s.`))
            }
            className="min-h-10 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 font-bold text-emerald-300"
          >
            Apply Slow Mode
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2 border-t border-[#1a3026] pt-3">
          <input
            type="text"
            value={testText}
            onChange={(e) => setTestText(e.target.value)}
            placeholder="Word filter test box (does NOT send)…"
            className="min-h-10 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white"
          />
          <button
            type="button"
            onClick={() => void adminApi.testModFilter(testText).then(setTestRes)}
            className="min-h-10 rounded-xl border border-[#244335] px-4 text-xs font-bold text-slate-200"
          >
            Test Filter
          </button>
          {testRes && (
            <span className="inline-flex items-center rounded-xl bg-[#06100c] px-3 text-xs font-bold text-emerald-300">
              {testRes.decision.toUpperCase()} {testRes.reason ? `· ${testRes.reason}` : ''}
            </span>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="kb-card p-5">
          <h3 className="mb-2 text-sm font-bold text-white">Moderation Queue ({queue.length})</h3>
          {queue.length === 0 ? (
            <p className="text-xs text-slate-400">Queue is clear.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {queue.map((q) => (
                <li key={q.id} className="rounded-xl border border-yellow-500/35 bg-yellow-500/10 p-3">
                  <div className="font-bold text-white">{q.userName}</div>
                  <p className="mt-0.5 text-slate-200">{q.text}</p>
                  <p className="mt-0.5 text-yellow-200">{q.reason}</p>
                  <div className="mt-2 flex gap-2">
                    <button type="button" onClick={() => void adminApi.approveQueue(q.id).then(load)} className="rounded-lg bg-emerald-500 px-3 py-1 font-bold text-[#050d0a]">Approve</button>
                    <button type="button" onClick={() => void adminApi.rejectQueue(q.id).then(load)} className="rounded-lg bg-red-500 px-3 py-1 font-bold text-white">Reject</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kb-card p-5">
          <h3 className="mb-2 text-sm font-bold text-white">Recent Chat (Pin / Delete)</h3>
          <ul className="kb-scroll max-h-72 space-y-2 overflow-y-auto text-xs">
            {messages.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-2 rounded-xl border border-[#1a3026] bg-[#06100c] p-2.5">
                <div>
                  <span className="font-bold text-emerald-300">{m.userName}:</span> {m.text}
                </div>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    title="Pin message"
                    onClick={() => void adminApi.pinChat('demo', m.isPinned ? null : m.id).then(load)}
                    className={`rounded p-1 ${m.isPinned ? 'bg-emerald-500 text-[#050d0a]' : 'text-slate-300 hover:bg-[#12261e]'}`}
                  >
                    <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    title="Delete message"
                    onClick={() => void adminApi.deleteChatMessage(m.id).then(load)}
                    className="rounded p-1 text-red-300 hover:bg-red-500/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="kb-card p-5">
          <h3 className="mb-2 text-sm font-bold text-white">Fan Chat Reports ({reports.length})</h3>
          {reports.length === 0 ? (
            <p className="text-xs text-slate-400">No open reports.</p>
          ) : (
            <ul className="kb-scroll max-h-60 space-y-2 overflow-y-auto text-xs">
              {reports.map((rep) => (
                <li key={rep.id} className="rounded-xl border border-red-500/35 bg-red-500/10 p-3">
                  <div className="font-bold text-red-200">{rep.reason}</div>
                  <p className="mt-0.5 text-[11px] text-slate-300">Msg ID: {rep.messageId}</p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void adminApi.updateChatReport(rep.id, 'resolved').then(() => {
                          onToast('Report marked resolved.');
                          void load();
                        })
                      }
                      className="rounded-lg bg-emerald-500 px-3 py-1 font-bold text-[#050d0a]"
                    >
                      Resolve
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void adminApi.updateChatReport(rep.id, 'dismissed').then(() => {
                          onToast('Report dismissed.');
                          void load();
                        })
                      }
                      className="rounded-lg border border-[#244335] px-3 py-1 font-bold text-slate-200"
                    >
                      Dismiss
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kb-card p-5">
          <h3 className="mb-2 text-sm font-bold text-white">Poll Results History ({pollHistory.length})</h3>
          {pollHistory.length === 0 ? (
            <p className="text-xs text-slate-400">No polls created yet.</p>
          ) : (
            <ul className="kb-scroll max-h-60 space-y-2 overflow-y-auto text-xs">
              {pollHistory.map((p) => (
                <li key={p.id} className="rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-bold text-white">{p.question}</span>
                    <span className="shrink-0 rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-blue-200">
                      {p.status} · {p.totalVotes}v
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-1">
                    {(p.options || []).map((opt: string, idx: number) => {
                      const c = p.counts?.[idx] || 0;
                      const pct = p.totalVotes > 0 ? Math.round((c / p.totalVotes) * 100) : 0;
                      return (
                        <div key={idx} className="flex items-center justify-between text-[11px] text-slate-300">
                          <span className="truncate">{opt}</span>
                          <span className="tabular-nums font-semibold text-emerald-300">{c} ({pct}%)</span>
                        </div>
                      );
                    })}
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

export function PredictionsAiSystemSection({
  tab,
  onToast,
  confirmAction,
}: {
  tab: 'predictions' | 'ai' | 'system';
  onToast: (msg: string, isErr?: boolean) => void;
  confirmAction: (title: string, message: string, fn: () => Promise<void>) => void;
}) {
  const [predSettings, setPredSettings] = useState<Record<string, any>>({ exactPoints: 10, adjacentPoints: 3 });
  const [snapshots, setSnapshots] = useState<Array<Record<string, any>>>([]);
  const [snapName, setSnapName] = useState('');
  const [fraud, setFraud] = useState<Record<string, any>>({ suspiciousIps: [], lateAttemptFlags: [] });

  const [aiSettings, setAiSettings] = useState<Record<string, any>>({});
  const [prompts, setPrompts] = useState<Record<string, any>>({ commentary: '', ask: '', history: [] });
  const [previewSample, setPreviewSample] = useState('Batsman hits a SIX off Bumrah, 145/3 in 16.2 overs');
  const [previewOut, setPreviewOut] = useState('');
  const [qualitySamples, setQualitySamples] = useState<Array<Record<string, any>>>([]);

  const [sys, setSys] = useState<Record<string, any> | null>(null);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Array<Record<string, any>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, any>>>([]);
  const [historyStatus, setHistoryStatus] = useState<{ meta: Record<string, any>; logs: Array<Record<string, any>> } | null>(null);

  const load = async () => {
    try {
      if (tab === 'predictions') {
        const [ps, sn, fr] = await Promise.all([
          adminApi.getPredictionSettings(),
          adminApi.getLeaderboardSnapshots('demo'),
          adminApi.getPredictionFraud(),
        ]);
        setPredSettings(ps);
        setSnapshots(sn.snapshots);
        setFraud(fr);
      } else if (tab === 'ai') {
        const [as, pr, q] = await Promise.all([
          adminApi.getAiSettings(),
          adminApi.getAiPrompts(),
          adminApi.getAiQuality(),
        ]);
        setAiSettings(as);
        setPrompts(pr);
        setQualitySamples(q.samples);
      } else {
        const [s, fl, er, au, hs] = await Promise.all([
          adminApi.getSystem(),
          adminApi.getFeatureFlags(),
          adminApi.getErrors(),
          adminApi.getAudit(50),
          adminApi.getHistoryStatus().catch(() => null),
        ]);
        setSys(s);
        setFlags(fl);
        setErrors(er.errors);
        setAuditLogs(au.logs);
        setHistoryStatus(hs);
      }
    } catch (e: any) {
      onToast(e.message, true);
    }
  };

  useEffect(() => {
    void load();
  }, [tab]);

  if (tab === 'predictions') {
    return (
      <div className="space-y-5">
        <div className="kb-card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-white">Prediction Scoring &amp; Export</h3>
            <button
              type="button"
              onClick={() => void adminApi.downloadPredictionsCsv('demo')}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#244335] px-3 text-xs font-bold text-slate-200"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export CSV
            </button>
          </div>
          <p className="mb-3 text-xs text-slate-400">Buckets fixed to 0-5 / 6-10 / 11+. Lock at over start cannot be disabled.</p>
          <div className="flex flex-wrap items-end gap-3 text-xs">
            <label>
              Exact points
              <input type="number" value={predSettings.exactPoints} onChange={(e) => setPredSettings({ ...predSettings, exactPoints: Number(e.target.value) })} className="mt-1 block min-h-10 w-24 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white" />
            </label>
            <label>
              Adjacent points
              <input type="number" value={predSettings.adjacentPoints} onChange={(e) => setPredSettings({ ...predSettings, adjacentPoints: Number(e.target.value) })} className="mt-1 block min-h-10 w-24 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white" />
            </label>
            <button type="button" onClick={() => void adminApi.updatePredictionSettings({ exactPoints: predSettings.exactPoints, adjacentPoints: predSettings.adjacentPoints }).then(() => onToast('Prediction scoring updated.'))} className="min-h-10 rounded-xl bg-emerald-500 px-4 font-bold text-[#050d0a]">
              Save Points
            </button>
          </div>
        </div>

        <div className="kb-card p-5">
          <h3 className="mb-2 text-base font-bold text-white">Archive Season Leaderboard</h3>
          <div className="flex flex-wrap gap-2">
            <input type="text" value={snapName} onChange={(e) => setSnapName(e.target.value)} placeholder="Snapshot name (e.g. Week 1 Final)" className="min-h-11 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white" />
            <button
              type="button"
              onClick={() =>
                confirmAction('Archive Leaderboard?', 'Saves current standings as a snapshot and resets active points cleanly (prediction history is never deleted).', async () => {
                  await adminApi.archiveLeaderboard('demo', snapName || `Snapshot ${new Date().toLocaleDateString()}`);
                  setSnapName('');
                  onToast('Leaderboard archived!');
                  await load();
                })
              }
              className="min-h-11 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]"
            >
              Archive &amp; Start Fresh
            </button>
          </div>
          {snapshots.length > 0 && (
            <ul className="mt-3 space-y-2 text-xs">
              {snapshots.map((s) => (
                <li key={s.id} className="rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
                  <strong className="text-white">{s.name}</strong> · From cycle {s.fromCycle} · By {s.createdByEmail} · {(s.entries || []).length} ranked users
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kb-card p-5 text-xs">
          <h3 className="mb-2 text-sm font-bold text-white">Fraud Check Signals</h3>
          <p className="text-slate-400">Shared IPs: {fraud.suspiciousIps?.length || 0} · Late attempt flags: {fraud.lateAttemptFlags?.length || 0}</p>
        </div>
      </div>
    );
  }

  if (tab === 'ai') {
    return (
      <div className="space-y-5">
        <div className="kb-card p-5">
          <h3 className="mb-2 text-base font-bold text-white">AI Provider, Language &amp; Guardrail Settings</h3>
          <p className="mb-3 text-xs text-slate-400">
            API Key configured: <strong className={aiSettings.apiKeyConfigured ? 'text-emerald-300' : 'text-yellow-200'}>{aiSettings.apiKeyConfigured ? 'YES (hidden)' : 'NO (template fallback active)'}</strong>
          </p>
          <div className="grid gap-3 sm:grid-cols-4 text-xs">
            <select value={aiSettings.language || 'english'} onChange={(e) => setAiSettings({ ...aiSettings, language: e.target.value })} className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-white">
              <option value="english">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hindi">Hindi</option>
            </select>
            <input type="text" value={aiSettings.model || ''} onChange={(e) => setAiSettings({ ...aiSettings, model: e.target.value })} placeholder="Model name" className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-white" />
            <input type="number" value={aiSettings.timeoutMs || 3000} onChange={(e) => setAiSettings({ ...aiSettings, timeoutMs: Number(e.target.value) })} placeholder="Timeout ms" className="min-h-11 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-white" />
            <button type="button" onClick={() => void adminApi.updateAiSettings({ language: aiSettings.language, model: aiSettings.model, timeoutMs: aiSettings.timeoutMs }).then(() => onToast('AI settings saved.'))} className="min-h-11 rounded-xl bg-emerald-500 font-bold text-[#050d0a]">
              Save AI Settings
            </button>
          </div>
        </div>

        <div className="kb-card p-5 space-y-3">
          <h3 className="text-base font-bold text-white">Commentary Prompt Editor &amp; Preview</h3>
          <textarea rows={3} value={prompts.commentary || ''} onChange={(e) => setPrompts({ ...prompts, commentary: e.target.value })} className="w-full rounded-xl border border-[#244335] bg-[#06100c] p-3 text-xs text-white" />
          <div className="flex flex-wrap gap-2">
            <input type="text" value={previewSample} onChange={(e) => setPreviewSample(e.target.value)} className="min-h-10 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-xs text-white" />
            <button type="button" onClick={() => void adminApi.previewAiPrompt({ kind: 'commentary', prompt: prompts.commentary, sampleInput: previewSample }).then((r) => setPreviewOut(`${r.output} (${r.source}, ${r.latencyMs}ms)`))} className="min-h-10 rounded-xl border border-emerald-500/40 px-3 text-xs font-bold text-emerald-300">
              Preview
            </button>
            <button type="button" onClick={() => void adminApi.updateAiPrompt('commentary', prompts.commentary).then(() => { onToast('Prompt version saved.'); void load(); })} className="min-h-10 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]">
              Save Version
            </button>
          </div>
          {previewOut && <p className="rounded-xl bg-[#06100c] p-3 text-xs text-emerald-200">{previewOut}</p>}
        </div>

        <div className="kb-card p-5">
          <h3 className="mb-2 text-sm font-bold text-white">Recent Commentary Quality Review</h3>
          <ul className="space-y-2 text-xs">
            {qualitySamples.slice(0, 5).map((s) => (
              <li key={s.seq} className="flex items-center justify-between gap-3 rounded-xl border border-[#1a3026] bg-[#06100c] p-2.5">
                <span className="truncate text-slate-200">#{s.seq} ({s.commentarySource}): {s.commentary}</span>
                <div className="flex shrink-0 gap-1">
                  <button type="button" onClick={() => void adminApi.rateAiQuality({ kind: 'commentary', inputSummary: `#${s.seq}`, outputText: s.commentary, rating: 'up', source: s.commentarySource }).then(() => onToast('Rated 👍'))} className="rounded p-1.5 text-emerald-300 hover:bg-emerald-500/20"><ThumbsUp className="h-3.5 w-3.5" /></button>
                  <button type="button" onClick={() => void adminApi.rateAiQuality({ kind: 'commentary', inputSummary: `#${s.seq}`, outputText: s.commentary, rating: 'down', source: s.commentarySource }).then(() => onToast('Rated 👎'))} className="rounded p-1.5 text-red-300 hover:bg-red-500/20"><ThumbsDown className="h-3.5 w-3.5" /></button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  // System, Backup, Feature Flags, Error Log, Audit Log
  return (
    <div className="space-y-5">
      {sys && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 tabular-nums">
          <div className="kb-card p-4"><div className="text-xs text-slate-400">Uptime / Node</div><div className="mt-1 text-lg font-black text-white">{sys.uptimeSeconds}s · {sys.nodeVersion}</div></div>
          <div className="kb-card p-4"><div className="text-xs text-slate-400">Memory (RSS / Heap)</div><div className="mt-1 text-lg font-black text-white">{sys.memoryMb.rss}MB / {sys.memoryMb.heapUsed}MB</div></div>
          <div className="kb-card p-4"><div className="text-xs text-slate-400">WS Connections Now</div><div className="mt-1 text-lg font-black text-emerald-300">{sys.wsConnectionsNow}</div></div>
          <div className="kb-card p-4"><div className="text-xs text-slate-400">Rows (Balls / Users / Chat)</div><div className="mt-1 text-lg font-black text-white">{sys.counts.balls} / {sys.counts.users} / {sys.counts.messages}</div></div>
        </div>
      )}

      <div className="kb-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-white">Cricsheet Historical Archive</h3>
            <p className="text-xs text-slate-400">
              {historyStatus?.meta
                ? `${historyStatus.meta.totalMatches} matches · ${historyStatus.meta.totalBalls} balls · Scope: ${historyStatus.meta.dateRange?.from ?? '—'} to ${historyStatus.meta.dateRange?.to ?? '—'}`
                : 'Historical data: Cricsheet.org (ODC-BY)'}
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              void adminApi
                .triggerHistoryImport()
                .then((r) => onToast(r.message))
                .catch((e) => onToast(e.message, true))
            }
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 text-xs font-bold text-emerald-300"
          >
            Trigger Import
          </button>
        </div>
      </div>

      <div className="kb-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-white">Backup &amp; Restore</h3>
            <p className="text-xs text-slate-400">Download full JSON backup (audit-logged). Restores settings &amp; teams safely.</p>
          </div>
          <button
            type="button"
            onClick={() => void adminApi.downloadBackup().then(() => onToast('Backup downloaded.'))}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a]"
          >
            <Download className="h-4 w-4" aria-hidden="true" /> Download Backup
          </button>
        </div>
      </div>

      <div className="kb-card p-5">
        <h3 className="mb-3 text-base font-bold text-white">Feature Flags</h3>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6 text-xs">
          {Object.entries(flags).map(([k, val]) => (
            <button
              key={k}
              type="button"
              onClick={() =>
                void adminApi.updateFeatureFlags({ [k]: !val }).then((res) => {
                  setFlags(res);
                  onToast(`Flag "${k}" turned ${!val ? 'ON' : 'OFF'}.`);
                })
              }
              className={`min-h-12 rounded-xl border p-2.5 font-bold transition ${
                val ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300' : 'border-[#244335] bg-[#06100c] text-slate-400'
              }`}
            >
              {k}
              <span className="block text-[10px] uppercase">{val ? 'ON' : 'OFF'}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="kb-card p-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Error Logs ({errors.length})</h3>
            {errors.length > 0 && (
              <button type="button" onClick={() => confirmAction('Clear errors?', 'Clear stored error logs?', async () => { await adminApi.clearErrors(); await load(); })} className="text-xs text-red-300 hover:underline">
                Clear
              </button>
            )}
          </div>
          {errors.length === 0 ? (
            <p className="text-xs text-slate-400">Zero server errors logged.</p>
          ) : (
            <ul className="kb-scroll max-h-64 space-y-1.5 overflow-y-auto text-[11px]">
              {errors.map((e) => (
                <li key={e.id} className="rounded-lg bg-[#06100c] p-2 text-red-200">
                  [{e.statusCode}] {e.method} {e.route}: {e.message}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kb-card p-5">
          <h3 className="mb-2 text-sm font-bold text-white">Recent Audit Trail</h3>
          <ul className="kb-scroll max-h-64 space-y-1.5 overflow-y-auto text-[11px]">
            {auditLogs.map((a) => (
              <li key={a.id} className="rounded-lg bg-[#06100c] p-2 text-slate-300">
                <strong className="text-emerald-300">{a.action}</strong> on <span className="font-mono">{a.target}</span> by {a.adminEmail}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
