import { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Keyboard,
  Megaphone,
  Search,
  Server,
  ShieldCheck,
  Sliders,
  Target,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { adminApi } from '../../api/admin';
import { AnalyticsSection, BroadcastSection, SimulatorSection, TeamsMatchesSection } from './AdminSectionsA';
import { ModerationSection, PredictionsAiSystemSection, UsersSection } from './AdminSectionsB';

type AdminTab =
  | 'analytics'
  | 'broadcast'
  | 'teams'
  | 'simulator'
  | 'users'
  | 'moderation'
  | 'predictions'
  | 'ai'
  | 'system';

interface AdminDashboardProps {
  onClose: () => void;
}

export function AdminDashboard({ onClose }: AdminDashboardProps) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';

  const allTabs: Array<{ id: AdminTab; label: string; icon: typeof Activity; adminOnly?: boolean }> = [
    { id: 'analytics', label: 'Analytics', icon: Activity, adminOnly: true },
    { id: 'broadcast', label: 'Broadcast & Alerts', icon: Megaphone },
    { id: 'moderation', label: 'Moderation Pro', icon: ShieldCheck },
    { id: 'teams', label: 'Teams & Matches', icon: Users, adminOnly: true },
    { id: 'simulator', label: 'Simulator', icon: Sliders, adminOnly: true },
    { id: 'users', label: 'Users & RBAC', icon: Users, adminOnly: true },
    { id: 'predictions', label: 'Predictions Pro', icon: Target, adminOnly: true },
    { id: 'ai', label: 'AI Control', icon: Bot, adminOnly: true },
    { id: 'system', label: 'System & Backup', icon: Server, adminOnly: true },
  ];
  const tabs = allTabs.filter((t) => !t.adminOnly || isAdmin);

  const [activeTab, setActiveTab] = useState<AdminTab>(isAdmin ? 'analytics' : 'broadcast');
  const [toast, setToast] = useState<{ msg: string; isErr?: boolean } | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    fn: () => Promise<void>;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [searchRes, setSearchRes] = useState<Record<string, any> | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  const showToast = (msg: string, isErr = false) => {
    setToast({ msg, isErr });
    window.setTimeout(() => setToast(null), 4000);
  };

  const confirmAction = (title: string, message: string, fn: () => Promise<void>) => {
    setConfirmState({ title, message, fn });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (e.key === '?' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        setHelpOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setHelpOpen(false);
        setConfirmState(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!searchOpen || !searchQ.trim()) {
      setSearchRes(null);
      return;
    }
    const t = window.setTimeout(() => {
      void adminApi.search(searchQ.trim()).then(setSearchRes).catch(() => {});
    }, 200);
    return () => window.clearTimeout(t);
  }, [searchOpen, searchQ]);

  return (
    <div className="min-h-dvh bg-[#050d0a] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-[#1a3026] bg-[#050d0a]/95 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1800px] flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-6">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-6 w-6 text-emerald-400" aria-hidden="true" />
            <div>
              <h1 className="text-base font-extrabold text-white sm:text-lg">
                Krikbuzz <span className="text-emerald-400">Admin Console</span>
              </h1>
              <p className="text-[11px] text-slate-400">
                Role: <strong className="text-emerald-300 uppercase">{user?.role}</strong> · All actions audit-logged
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#244335] bg-[#0b1712] px-3 text-xs text-slate-300 hover:border-emerald-400"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="rounded bg-[#12261e] px-1.5 py-0.5 text-[10px]">Ctrl+K</kbd>
            </button>
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              aria-label="Keyboard shortcuts"
              className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-xl border border-[#244335] bg-[#0b1712] text-slate-300 hover:border-emerald-400"
            >
              <Keyboard className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 text-xs font-bold text-[#050d0a] hover:bg-emerald-400"
            >
              <X className="h-4 w-4" aria-hidden="true" /> Back to Live
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1800px] px-4 py-5 md:px-6">
        <nav aria-label="Admin sections" className="kb-scroll mb-5 flex gap-2 overflow-x-auto pb-1">
          {tabs.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl border px-4 text-xs font-bold transition ${
                  activeTab === t.id
                    ? 'border-emerald-400 bg-emerald-500 text-[#050d0a]'
                    : 'border-[#1a3026] bg-[#0b1712] text-slate-300 hover:border-emerald-500/40'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {t.label}
              </button>
            );
          })}
        </nav>

        {toast && (
          <div
            role="status"
            className={`mb-4 rounded-xl border px-4 py-2.5 text-xs font-semibold ${
              toast.isErr
                ? 'border-red-500/45 bg-red-500/12 text-red-200'
                : 'border-emerald-500/45 bg-emerald-500/12 text-emerald-200'
            }`}
          >
            {toast.msg}
          </div>
        )}

        {activeTab === 'analytics' && <AnalyticsSection onToast={showToast} />}
        {activeTab === 'broadcast' && <BroadcastSection isAdmin={isAdmin} onToast={showToast} />}
        {activeTab === 'teams' && <TeamsMatchesSection onToast={showToast} confirmAction={confirmAction} />}
        {activeTab === 'simulator' && <SimulatorSection onToast={showToast} />}
        {activeTab === 'users' && <UsersSection onToast={showToast} confirmAction={confirmAction} />}
        {activeTab === 'moderation' && <ModerationSection onToast={showToast} />}
        {(activeTab === 'predictions' || activeTab === 'ai' || activeTab === 'system') && (
          <PredictionsAiSystemSection tab={activeTab} onToast={showToast} confirmAction={confirmAction} />
        )}
      </div>

      {/* Confirmation Modal */}
      {confirmState && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="kb-card w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-white">{confirmState.title}</h2>
            <p className="mt-2 text-sm text-slate-300">{confirmState.message}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmState(null)} className="min-h-11 rounded-xl border border-[#244335] px-4 text-xs font-bold text-slate-300">Cancel</button>
              <button
                type="button"
                onClick={async () => {
                  const fn = confirmState.fn;
                  setConfirmState(null);
                  try {
                    await fn();
                  } catch (e: any) {
                    showToast(e.message || 'Action failed', true);
                  }
                }}
                className="min-h-11 rounded-xl bg-red-500 px-4 text-xs font-bold text-white"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ctrl+K Global Search Modal */}
      {searchOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 p-4 pt-20" role="dialog" aria-modal="true">
          <div className="kb-card w-full max-w-lg p-4">
            <div className="flex items-center gap-2">
              <Search className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <input
                type="text"
                autoFocus
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search users, ball seq #, chat messages, audit actions…"
                className="min-h-11 flex-1 bg-transparent text-sm text-white outline-none"
              />
              <button type="button" onClick={() => setSearchOpen(false)} className="rounded p-1 text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>
            {searchRes && (
              <div className="mt-3 max-h-72 space-y-3 overflow-y-auto border-t border-[#1a3026] pt-3 text-xs">
                {searchRes.users?.length > 0 && (
                  <div><div className="mb-1 font-bold text-emerald-300">Users</div>{searchRes.users.map((u: any) => <div key={u.id} className="py-0.5 text-slate-200">{u.name} · {u.email} ({u.role})</div>)}</div>
                )}
                {searchRes.balls?.length > 0 && (
                  <div><div className="mb-1 font-bold text-emerald-300">Balls</div>{searchRes.balls.map((b: any) => <div key={b.seq} className="py-0.5 text-slate-200">#{b.seq} ({b.oversCompleted}) {b.commentary}</div>)}</div>
                )}
                {searchRes.messages?.length > 0 && (
                  <div><div className="mb-1 font-bold text-emerald-300">Chat</div>{searchRes.messages.map((m: any) => <div key={m.id} className="py-0.5 text-slate-200">{m.userName}: {m.text}</div>)}</div>
                )}
                {searchRes.auditLogs?.length > 0 && (
                  <div><div className="mb-1 font-bold text-emerald-300">Audit</div>{searchRes.auditLogs.map((a: any) => <div key={a.id} className="py-0.5 text-slate-200">{a.action} · {a.target}</div>)}</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts Help Modal */}
      {helpOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="kb-card w-full max-w-sm p-5 text-sm">
            <h2 className="font-bold text-white">Keyboard Shortcuts</h2>
            <ul className="mt-3 space-y-2 text-xs text-slate-300">
              <li className="flex justify-between"><span>Global search</span><kbd className="rounded bg-[#12261e] px-2 py-0.5">Ctrl / Cmd + K</kbd></li>
              <li className="flex justify-between"><span>Toggle shortcuts help</span><kbd className="rounded bg-[#12261e] px-2 py-0.5">?</kbd></li>
              <li className="flex justify-between"><span>Close modal</span><kbd className="rounded bg-[#12261e] px-2 py-0.5">Esc</kbd></li>
            </ul>
            <button type="button" onClick={() => setHelpOpen(false)} className="mt-4 min-h-10 w-full rounded-xl bg-emerald-500 text-xs font-bold text-[#050d0a]">Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
