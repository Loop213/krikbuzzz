import { History, Radio, RefreshCw, LogOut, UserCircle2, ShieldCheck } from 'lucide-react';
import type { ConnectionStatus } from '../types';
import { useAuth } from '../context/AuthContext';

interface HeaderProps {
  status: ConnectionStatus;
  lastSeq: number;
  onRetry: () => void;
  onOpenAdmin?: () => void;
  onOpenArchive?: () => void;
}

export function Header({ status, lastSeq, onRetry, onOpenAdmin, onOpenArchive }: HeaderProps) {
  const { user, openAuthModal, logout } = useAuth();
  const isStaff = user && ['moderator', 'admin', 'super_admin'].includes(user.role);

  const statusConfig = {
    live: {
      label: 'Live',
      classes: 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300',
      icon: <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-live-dot" aria-hidden="true" />,
    },
    connecting: {
      label: 'Reconnecting…',
      classes: 'border-yellow-500/40 bg-yellow-500/12 text-yellow-200',
      icon: <RefreshCw className="h-3.5 w-3.5 animate-spin text-yellow-300" aria-hidden="true" />,
    },
    reconnecting: {
      label: 'Reconnecting…',
      classes: 'border-yellow-500/40 bg-yellow-500/12 text-yellow-200',
      icon: <RefreshCw className="h-3.5 w-3.5 animate-spin text-yellow-300" aria-hidden="true" />,
    },
    offline: {
      label: 'Offline',
      classes: 'border-red-500/45 bg-red-500/12 text-red-200',
      icon: <span className="h-2.5 w-2.5 rounded-full bg-red-500" aria-hidden="true" />,
    },
  }[status];

  return (
    <header className="sticky top-0 z-30 border-b border-[#1a3026] bg-[#050d0a]/92 backdrop-blur-md">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-[#050d0a] shadow-lg"
      >
        Skip to main content
      </a>

      <div className="mx-auto flex w-full max-w-[1800px] items-center justify-between gap-2 px-3 py-2.5 sm:px-4 md:px-6 md:py-3">
        {/* Brand + Live Status */}
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/40 sm:h-10 sm:w-10">
            <Radio className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="truncate text-base font-extrabold tracking-tight text-white sm:text-lg">
                Krikbuzz <span className="text-emerald-400">Live</span>
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold sm:gap-1.5 sm:px-2.5 sm:text-xs ${statusConfig.classes}`}
                role="status"
                aria-label={`Connection status: ${statusConfig.label}`}
              >
                {statusConfig.icon}
                <span className={status === 'reconnecting' || status === 'connecting' ? 'hidden sm:inline' : ''}>
                  {statusConfig.label}
                </span>
              </span>
            </div>
            <p className="truncate text-[11px] text-slate-400 tabular-nums sm:text-xs">
              Seq <span className="font-mono font-semibold text-slate-200">#{lastSeq}</span>
              <span className="hidden sm:inline"> · Native WebSocket stream</span>
            </p>
          </div>
        </div>

        {/* Account Controls */}
        <nav aria-label="Account" className="flex shrink-0 items-center gap-2">
          {onOpenArchive && (
            <button
              type="button"
              onClick={onOpenArchive}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#244335] bg-[#0b1712] px-3 text-xs font-bold text-slate-200 transition hover:border-emerald-400 hover:text-emerald-300"
            >
              <History className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <span className="hidden sm:inline">Match Archive</span>
            </button>
          )}
          {(status === 'offline' || status === 'reconnecting') && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-yellow-500/40 bg-yellow-500/10 px-3 text-xs font-semibold text-yellow-200 transition hover:bg-yellow-500/20"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Reconnect</span>
            </button>
          )}

          {user ? (
            <div className="flex items-center gap-2">
              {isStaff && onOpenAdmin && (
                <button
                  type="button"
                  onClick={onOpenAdmin}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-3 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/25"
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Admin Panel</span>
                </button>
              )}
              <div className="flex min-h-11 items-center gap-2 rounded-xl border border-[#1a3026] bg-[#0b1712] px-2.5 text-sm">
                <span
                  aria-hidden="true"
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold ${
                    isStaff
                      ? 'bg-emerald-500 text-[#050d0a]'
                      : 'bg-[#1a3026] text-emerald-300'
                  }`}
                >
                  {user.name
                    .split(/\s+/)
                    .map((s) => s[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase()}
                </span>
                <span className="max-w-[100px] truncate font-semibold text-slate-100 sm:max-w-[160px]">
                  {user.name}
                </span>
                {isStaff && (
                  <span className="hidden rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-300 sm:inline">
                    {user.role === 'super_admin' ? 'Super' : user.role}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={logout}
                aria-label="Logout"
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#1a3026] bg-[#0b1712] px-3.5 text-sm font-semibold text-slate-200 transition hover:border-red-500/50 hover:text-red-200"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={openAuthModal}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-500 px-4 text-sm font-bold text-[#050d0a] transition hover:bg-emerald-400"
            >
              Sign in
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}
