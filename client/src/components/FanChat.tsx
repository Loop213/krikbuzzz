import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowDown,
  Ban,
  BarChart3,
  Flag,
  MessageSquare,
  Pin,
  Plus,
  Reply,
  Send,
  Smile,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { ChatMessage, PinnedChatMessage, Poll } from '../types';

interface FanChatProps {
  matchId: string;
  messages: ChatMessage[];
  pinnedMessage?: PinnedChatMessage | null;
  slowModeSeconds?: number;
  onlineCount?: number;
  typingCount?: number;
  momentCounts?: Record<string, number>;
  polls?: Poll[];
  disabledReason?: string | null;
  onTyping?: (isTyping: boolean) => void;
  onMomentReaction?: (emoji: '🔥' | '👏' | '😮' | '❤️') => void;
  onPrependOlder?: (older: ChatMessage[]) => void;
  onPollUpdated?: (poll: Poll) => void;
}

const REACTION_EMOJIS = ['❤️', '🔥', '👏', '😮'] as const;
const REACTION_RING_CLS: Record<(typeof REACTION_EMOJIS)[number], string> = {
  '❤️': 'border-rose-400/80 shadow-[0_0_12px_rgba(251,113,133,0.45)]',
  '🔥': 'border-amber-400/80 shadow-[0_0_12px_rgba(251,191,36,0.45)]',
  '👏': 'border-emerald-400/80 shadow-[0_0_12px_rgba(52,211,153,0.45)]',
  '😮': 'border-sky-400/80 shadow-[0_0_12px_rgba(56,189,248,0.45)]',
};

interface FloatingParticle {
  id: number;
  emoji: string;
  leftPct: number;
  sizePx: number;
  durationMs: number;
  driftMid: number;
  driftEnd: number;
  driftFinal: number;
  tiltA: number;
  tiltB: number;
}
const PICKER_EMOJIS = ['😀', '😂', '🔥', '👏', '❤️', '😮', '🏏', '💯', '🙌', '😢', '🎉', '💪'];
const BLOCKED_USERS_KEY = 'krikbuzz_blocked_users_v1';
const MAX_CHAT_LEN = 300;

function readBlockedUsers(): string[] {
  try {
    const raw = localStorage.getItem(BLOCKED_USERS_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function playChatBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 660;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.08);
  } catch {
    // ignore autoplay blocks
  }
}

/**
 * Safely renders text as React nodes — NO dangerouslySetInnerHTML!
 * Highlights @mentions and safely linkifies http(s) URLs with rel="noopener noreferrer".
 */
function renderSafeMessageText(text: string, currentUserName?: string) {
  const parts = text.split(/(https?:\/\/[^\s<>"']+|@[A-Za-z0-9_]+)/g);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-emerald-400/70 underline-offset-2 hover:text-emerald-300"
        >
          {part}
        </a>
      );
    }
    if (part.startsWith('@') && part.length > 1) {
      const mentioned = part.slice(1).toLowerCase();
      const isMe = Boolean(currentUserName && currentUserName.toLowerCase().startsWith(mentioned));
      return (
        <span
          key={idx}
          className={`rounded px-1 font-semibold ${
            isMe ? 'bg-emerald-500/30 text-emerald-200' : 'text-sky-300'
          }`}
        >
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function BadgeChip({ badge }: { badge?: string | null }) {
  if (!badge) return null;
  if (badge === 'admin') {
    return (
      <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-red-300">
        Admin
      </span>
    );
  }
  if (badge === 'top_predictor') {
    return (
      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-300">
        Top #1
      </span>
    );
  }
  if (badge === 'new_fan') {
    return (
      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-sky-300">
        New
      </span>
    );
  }
  return null;
}

export function FanChat({
  matchId,
  messages,
  pinnedMessage,
  slowModeSeconds = 0,
  onlineCount = 0,
  typingCount = 0,
  momentCounts = {},
  polls = [],
  disabledReason,
  onTyping,
  onMomentReaction,
  onPrependOlder,
  onPollUpdated,
}: FanChatProps) {
  const { user, openAuthModal } = useAuth();
  const inputId = useId();

  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [pinnedDismissedId, setPinnedDismissedId] = useState<string | null>(null);

  const [soundOn, setSoundOn] = useState(false);
  const [blockedUsers, setBlockedUsers] = useState<string[]>(() => readBlockedUsers());
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(true);

  const [slowCooldown, setSlowCooldown] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isAtBottom, setIsAtBottom] = useState(true);

  const [pollFormOpen, setPollFormOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOpts, setPollOpts] = useState<string[]>(['', '']);
  const [pollBusy, setPollBusy] = useState(false);

  const [particles, setParticles] = useState<FloatingParticle[]>([]);
  const [activeMomentPop, setActiveMomentPop] = useState<Record<string, number>>({});
  const particleIdRef = useRef(0);
  const prevMomentCountsRef = useRef<Record<string, number>>(momentCounts);
  const particleTimersRef = useRef<number[]>([]);

  const spawnBurst = useCallback((emoji: string, count = 3) => {
    const newItems: FloatingParticle[] = [];
    for (let i = 0; i < count; i++) {
      particleIdRef.current += 1;
      const id = particleIdRef.current;
      const durationMs = 1150 + Math.floor(Math.random() * 450);
      newItems.push({
        id,
        emoji,
        leftPct: 18 + Math.random() * 68,
        sizePx: 20 + Math.floor(Math.random() * 14),
        durationMs,
        driftMid: Math.round((Math.random() - 0.5) * 28),
        driftEnd: Math.round((Math.random() - 0.5) * 44),
        driftFinal: Math.round((Math.random() - 0.5) * 52),
        tiltA: Math.round((Math.random() - 0.5) * 24),
        tiltB: Math.round((Math.random() - 0.5) * 28),
      });

      const t = window.setTimeout(() => {
        setParticles((prev) => prev.filter((p) => p.id !== id));
      }, durationMs + 80);
      particleTimersRef.current.push(t);
    }

    setParticles((prev) => {
      const merged = [...prev, ...newItems];
      return merged.length > 24 ? merged.slice(merged.length - 24) : merged;
    });
    setActiveMomentPop((prev) => ({ ...prev, [emoji]: (prev[emoji] || 0) + 1 }));
  }, []);

  useEffect(() => {
    const prev = prevMomentCountsRef.current;
    for (const em of REACTION_EMOJIS) {
      const prevVal = prev[em] || 0;
      const nextVal = momentCounts[em] || 0;
      if (nextVal > prevVal) {
        spawnBurst(em, Math.min(3, Math.max(1, nextVal - prevVal)));
      }
    }
    prevMomentCountsRef.current = momentCounts;
  }, [momentCounts, spawnBurst]);

  useEffect(() => {
    return () => {
      for (const t of particleTimersRef.current) window.clearTimeout(t);
      particleTimersRef.current = [];
    };
  }, []);

  const handleMomentClick = (em: (typeof REACTION_EMOJIS)[number]) => {
    spawnBurst(em, 4);
    onMomentReaction?.(em);
  };

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const prevLenRef = useRef(messages.length);
  const typingTimeoutRef = useRef<number | null>(null);

  const visibleMessages = useMemo(
    () => messages.filter((m) => m.isSystem || !blockedUsers.includes(m.userId)),
    [messages, blockedUsers]
  );

  // Recent chatters for @mention autocomplete
  const recentChatters = useMemo(() => {
    const names = new Set<string>();
    for (let i = messages.length - 1; i >= 0 && names.size < 12; i--) {
      const m = messages[i];
      if (!m.isSystem && m.userName && m.userId !== user?.id) {
        names.add(m.userName.split(/\s+/)[0]);
      }
    }
    return Array.from(names);
  }, [messages, user?.id]);

  const mentionMatch = text.match(/@([A-Za-z0-9_]*)$/);
  const mentionSuggestions = mentionMatch
    ? recentChatters.filter((n) => n.toLowerCase().startsWith(mentionMatch[1].toLowerCase())).slice(0, 5)
    : [];

  // Slow mode countdown tick
  useEffect(() => {
    if (slowCooldown <= 0) return;
    const t = window.setTimeout(() => setSlowCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [slowCooldown]);

  const handleScroll = useCallback(() => {
    const el = listContainerRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setIsAtBottom(nearBottom);
    if (nearBottom) setUnreadCount(0);
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = listContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setIsAtBottom(true);
      setUnreadCount(0);
    }
  }, []);

  // Scroll internally ONLY when user is near the bottom; otherwise increment unread badge
  useEffect(() => {
    const added = messages.length - prevLenRef.current;
    prevLenRef.current = messages.length;
    if (added <= 0) return;

    const latest = messages[messages.length - 1];
    if (soundOn && latest && latest.userId !== user?.id) {
      playChatBeep();
    }

    const el = listContainerRef.current;
    if (!el) return;
    if (isAtBottom || latest?.userId === user?.id) {
      el.scrollTop = el.scrollHeight;
      setUnreadCount(0);
    } else {
      setUnreadCount((c) => c + added);
    }
  }, [messages, isAtBottom, soundOn, user?.id]);

  const handleLoadOlder = async () => {
    if (loadingOlder || visibleMessages.length === 0) return;
    const oldest = messages[0];
    if (!oldest) return;
    setLoadingOlder(true);
    const el = listContainerRef.current;
    const prevHeight = el?.scrollHeight || 0;
    try {
      const res = await api.getChat(matchId, oldest.id, 30);
      if (res.messages.length === 0) {
        setHasMoreOlder(false);
      } else {
        onPrependOlder?.(res.messages);
        if (!res.hasMore) setHasMoreOlder(false);
        requestAnimationFrame(() => {
          if (el) el.scrollTop = el.scrollHeight - prevHeight;
        });
      }
    } catch {
      setError('Could not load older messages.');
    } finally {
      setLoadingOlder(false);
    }
  };

  const triggerTyping = () => {
    if (!user || !onTyping) return;
    onTyping(true);
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = window.setTimeout(() => {
      onTyping(false);
    }, 2500);
  };

  const sendMessage = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setError('Message cannot be empty.');
      return;
    }
    if (!user) {
      openAuthModal();
      return;
    }
    if (slowCooldown > 0) return;

    setSending(true);
    setError('');
    setNotice('');
    try {
      const res = await api.sendChat(matchId, trimmed, replyTo?.id || null);
      setText('');
      setReplyTo(null);
      setEmojiPickerOpen(false);
      onTyping?.(false);
      if (res.queued) {
        setNotice('Message sent for moderator review.');
      } else if (slowModeSeconds > 0 && !['moderator', 'admin', 'super_admin'].includes(user.role)) {
        setSlowCooldown(slowModeSeconds);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setError(err.message);
          if (err.code === 'SLOW_MODE' && err.retryAfterSeconds) {
            setSlowCooldown(err.retryAfterSeconds);
          }
        } else if (err.status === 422) {
          setError(`Blocked by moderation: ${err.message}`);
        } else {
          setError(err.message);
        }
      } else {
        setError('Could not send message. Please retry.');
      }
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const handleReact = async (messageId: string, emoji: string) => {
    if (!user) {
      openAuthModal();
      return;
    }
    try {
      await api.reactChat(matchId, messageId, emoji);
      spawnBurst(emoji, 2);
    } catch {
      setError('Could not update reaction.');
    }
  };

  const handleReport = async (messageId: string) => {
    if (!user) {
      openAuthModal();
      return;
    }
    try {
      await api.reportChat(matchId, messageId, 'Reported by fan');
      setNotice('Message reported to moderators.');
      window.setTimeout(() => setNotice(''), 2500);
    } catch {
      setError('Could not report message.');
    }
  };

  const toggleBlockUser = (userId: string) => {
    const updated = blockedUsers.includes(userId)
      ? blockedUsers.filter((id) => id !== userId)
      : [...blockedUsers, userId];
    setBlockedUsers(updated);
    try {
      localStorage.setItem(BLOCKED_USERS_KEY, JSON.stringify(updated));
    } catch {
      // ignore
    }
  };

  const handleCreatePoll = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) {
      openAuthModal();
      return;
    }
    const cleanOpts = pollOpts.map((o) => o.trim()).filter(Boolean);
    if (pollQuestion.trim().length < 5 || cleanOpts.length < 2) {
      setError('Poll needs a question (5+ chars) and at least 2 options.');
      return;
    }
    setPollBusy(true);
    setError('');
    try {
      const created = await api.createPoll(matchId, {
        question: pollQuestion.trim(),
        options: cleanOpts,
        durationMinutes: 5,
      });
      onPollUpdated?.(created);
      setPollQuestion('');
      setPollOpts(['', '']);
      setPollFormOpen(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create poll.');
    } finally {
      setPollBusy(false);
    }
  };

  const handleVote = async (pollId: string, optionIndex: number) => {
    if (!user) {
      openAuthModal();
      return;
    }
    try {
      const updated = await api.votePoll(matchId, pollId, optionIndex);
      onPollUpdated?.(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not submit vote.');
    }
  };

  const activePoll = polls[0] || null;
  const showPinned = pinnedMessage && pinnedMessage.id !== pinnedDismissedId;

  return (
    <section className="kb-card flex min-w-0 flex-col p-4 sm:p-5" aria-label="Live fan chat">
      {/* Header: title, online presence, sound toggle, poll button */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="inline-flex items-center gap-1.5 text-base font-bold text-white">
            <MessageSquare className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Live Fan Chat
          </h2>
          <span
            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 tabular-nums"
            title="Live fans connected"
          >
            <Users className="h-3 w-3" aria-hidden="true" />
            {Math.max(1, onlineCount)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPollFormOpen((prev) => !prev)}
            aria-label="Create or toggle poll"
            className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-[#244335] bg-[#06100c] px-2 text-[10px] font-semibold text-slate-300 hover:border-emerald-400 hover:text-white"
          >
            <BarChart3 className="h-3 w-3" aria-hidden="true" />
            Poll
          </button>
          <button
            type="button"
            onClick={() => setSoundOn((prev) => !prev)}
            aria-label={soundOn ? 'Mute chat sound' : 'Enable chat sound'}
            aria-pressed={soundOn}
            className={`inline-flex min-h-7 min-w-7 items-center justify-center rounded-lg border transition ${
              soundOn
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-[#244335] bg-[#06100c] text-slate-400 hover:text-white'
            }`}
          >
            {soundOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Match moment burst reactions */}
      <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#1a3026] bg-[#06100c] px-2.5 py-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Moments
        </span>
        <div className="flex items-center gap-1.5">
          {REACTION_EMOJIS.map((em) => {
            const popKey = activeMomentPop[em] || 0;
            return (
              <button
                key={`${em}-${popKey}`}
                type="button"
                onClick={() => handleMomentClick(em)}
                aria-label={`Send ${em} reaction burst`}
                className={`inline-flex items-center gap-1 rounded-full border bg-[#0d1c16] px-2 py-0.5 text-xs text-slate-200 transition hover:scale-105 hover:border-emerald-400 active:scale-90 ${
                  popKey > 0 ? `animate-reaction-pop ${REACTION_RING_CLS[em]}` : 'border-[#244335]'
                }`}
              >
                <span>{em}</span>
                <span className="text-[10px] font-bold tabular-nums text-emerald-300">
                  {momentCounts[em] || 0}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Pinned banner */}
      {showPinned && (
        <div className="mb-2.5 flex items-start justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
          <div className="flex min-w-0 items-start gap-2">
            <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <p className="min-w-0 break-words">
              <strong className="text-emerald-300">{pinnedMessage.userName}:</strong> {pinnedMessage.text}
            </p>
          </div>
          <button
            type="button"
            aria-label="Dismiss pinned message"
            onClick={() => setPinnedDismissedId(pinnedMessage.id)}
            className="text-emerald-200/70 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Active Poll card */}
      {activePoll && !pollFormOpen && (
        <div className="mb-2.5 rounded-xl border border-blue-500/35 bg-blue-500/10 p-3 text-xs">
          <div className="mb-1.5 flex items-start justify-between gap-2">
            <p className="font-bold text-blue-100">{activePoll.question}</p>
            <span className="shrink-0 rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-blue-200">
              {activePoll.status} · {activePoll.totalVotes}v
            </span>
          </div>
          <div className="space-y-1.5">
            {activePoll.options.map((opt, idx) => {
              const count = activePoll.counts[idx] || 0;
              const pct = activePoll.totalVotes > 0 ? Math.round((count / activePoll.totalVotes) * 100) : 0;
              return (
                <button
                  key={`${opt}-${idx}`}
                  type="button"
                  disabled={activePoll.status === 'closed'}
                  onClick={() => void handleVote(activePoll.id, idx)}
                  className="relative w-full overflow-hidden rounded-lg border border-blue-400/30 bg-[#06100c] px-2.5 py-1.5 text-left transition hover:border-blue-300 disabled:cursor-default"
                >
                  <div
                    className="absolute inset-y-0 left-0 bg-blue-500/25 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                  <div className="relative flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-medium text-slate-100">{opt}</span>
                    <span className="shrink-0 font-bold tabular-nums text-blue-200">{pct}%</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Create Poll Form */}
      {pollFormOpen && (
        <form onSubmit={handleCreatePoll} className="mb-2.5 space-y-2 rounded-xl border border-[#244335] bg-[#06100c] p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-white">Create Fan Poll (5 min)</span>
            <button type="button" onClick={() => setPollFormOpen(false)} className="text-slate-400 hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            type="text"
            value={pollQuestion}
            maxLength={160}
            onChange={(e) => setPollQuestion(e.target.value)}
            placeholder="Who wins from here?"
            className="w-full rounded-lg border border-[#244335] bg-[#0a1812] px-2.5 py-1.5 text-white placeholder:text-slate-500"
          />
          {pollOpts.map((opt, idx) => (
            <input
              key={idx}
              type="text"
              value={opt}
              maxLength={60}
              onChange={(e) => {
                const next = [...pollOpts];
                next[idx] = e.target.value;
                setPollOpts(next);
              }}
              placeholder={`Option ${idx + 1}`}
              className="w-full rounded-lg border border-[#244335] bg-[#0a1812] px-2.5 py-1.5 text-white placeholder:text-slate-500"
            />
          ))}
          <div className="flex items-center justify-between">
            {pollOpts.length < 4 ? (
              <button
                type="button"
                onClick={() => setPollOpts([...pollOpts, ''])}
                className="inline-flex items-center gap-1 text-[11px] text-emerald-300 hover:underline"
              >
                <Plus className="h-3 w-3" /> Add option
              </button>
            ) : <span />}
            <button
              type="submit"
              disabled={pollBusy}
              className="rounded-lg bg-emerald-500 px-3 py-1 font-bold text-[#050d0a] hover:bg-emerald-400 disabled:opacity-50"
            >
              Launch Poll
            </button>
          </div>
        </form>
      )}

      {disabledReason && (
        <div className="mb-2.5 rounded-xl border border-yellow-500/40 bg-yellow-500/10 px-3 py-2 text-xs text-yellow-200">
          {disabledReason}
        </div>
      )}

      {/* Blocked users indicator */}
      {blockedUsers.length > 0 && (
        <div className="mb-2 flex items-center justify-between text-[10px] text-slate-400">
          <span>{blockedUsers.length} user(s) hidden locally</span>
          <button
            type="button"
            onClick={() => {
              setBlockedUsers([]);
              localStorage.removeItem(BLOCKED_USERS_KEY);
            }}
            className="text-emerald-300 hover:underline"
          >
            Unblock all
          </button>
        </div>
      )}

      {/* Scrollable chat feed + floating emoji burst overlay */}
      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-xl"
        >
          {particles.map((p) => {
            const style = {
              left: `${p.leftPct}%`,
              fontSize: `${p.sizePx}px`,
              '--burst-dur': `${p.durationMs}ms`,
              '--drift-x-mid': `${p.driftMid}px`,
              '--drift-x-end': `${p.driftEnd}px`,
              '--drift-x-final': `${p.driftFinal}px`,
              '--tilt-a': `${p.tiltA}deg`,
              '--tilt-b': `${p.tiltB}deg`,
            } as CSSProperties;
            return (
              <span key={p.id} style={style} className="animate-float-reaction select-none drop-shadow-md">
                {p.emoji}
              </span>
            );
          })}
        </div>

        <div
          ref={listContainerRef}
          onScroll={handleScroll}
          className="kb-scroll h-72 space-y-2.5 overflow-y-auto rounded-xl border border-[#1a3026] bg-[#06100c] p-3"
        >
          {hasMoreOlder && messages.length >= 30 && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => void handleLoadOlder()}
                className="rounded-full border border-[#244335] bg-[#0d1c16] px-3 py-1 text-[10px] font-semibold text-slate-300 hover:border-emerald-400 hover:text-white disabled:opacity-50"
              >
                {loadingOlder ? 'Loading…' : 'Load older messages'}
              </button>
            </div>
          )}

          {visibleMessages.length === 0 ? (
            <p className="py-16 text-center text-sm text-slate-400">
              No messages yet. Kick off the match banter!
            </p>
          ) : (
            <ul className="space-y-2.5" aria-label="Chat messages">
              {visibleMessages.map((m) => {
                if (m.isSystem) {
                  return (
                    <li key={m.id} className="flex justify-center">
                      <div className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-center text-[11px] font-medium text-emerald-200">
                        {m.text}
                      </div>
                    </li>
                  );
                }

                const isMine = Boolean(user && m.userId === user.id);
                const reactionsEntries = Object.entries(m.reactions || {}).filter(([, c]) => c > 0);
                return (
                  <li key={m.id} className={`group flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                    <div
                      className={`max-w-[88%] rounded-2xl px-3 py-2 text-xs shadow-sm ${
                        isMine
                          ? 'rounded-br-sm border border-emerald-500/45 bg-emerald-500/20 text-emerald-50'
                          : 'rounded-bl-sm border border-[#1d362b] bg-[#0f2019] text-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className={`font-bold ${isMine ? 'text-emerald-300' : 'text-slate-200'}`}>
                            {isMine ? 'You' : m.userName}
                          </span>
                          <BadgeChip badge={m.badge} />
                        </div>
                        <time className="text-[10px] text-slate-400 tabular-nums">
                          {new Date(m.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </time>
                      </div>

                      {m.replyToPreview && (
                        <div className="mt-1 rounded border-l-2 border-emerald-400/70 bg-black/25 px-2 py-1 text-[10px] text-slate-300">
                          <strong className="text-emerald-300">{m.replyToPreview.userName}:</strong>{' '}
                          <span className="line-clamp-1">{m.replyToPreview.text}</span>
                        </div>
                      )}

                      <p className="mt-1 break-words leading-snug">
                        {renderSafeMessageText(m.text, user?.name)}
                      </p>

                      {/* Reaction counts */}
                      {reactionsEntries.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {reactionsEntries.map(([em, count]) => (
                            <button
                              key={`${em}-${count}`}
                              type="button"
                              onClick={() => void handleReact(m.id, em)}
                              className="animate-reaction-badge inline-flex items-center gap-0.5 rounded-full border border-emerald-500/35 bg-black/30 px-1.5 py-0.5 text-[10px] text-white transition hover:scale-105 hover:border-emerald-400 active:scale-90"
                            >
                              <span>{em}</span>
                              <span className="tabular-nums">{count}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Message action bar (react / reply / report / block) */}
                    <div className="mt-0.5 flex items-center gap-1 opacity-75 transition group-hover:opacity-100">
                      {REACTION_EMOJIS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          aria-label={`React ${em}`}
                          onClick={() => void handleReact(m.id, em)}
                          className="rounded px-1 py-0.5 text-[10px] hover:bg-[#163026]"
                        >
                          {em}
                        </button>
                      ))}
                      <button
                        type="button"
                        aria-label="Reply to message"
                        onClick={() => setReplyTo(m)}
                        className="rounded p-1 text-slate-400 hover:bg-[#163026] hover:text-white"
                      >
                        <Reply className="h-3 w-3" />
                      </button>
                      {!isMine && (
                        <>
                          <button
                            type="button"
                            aria-label="Report message"
                            onClick={() => void handleReport(m.id)}
                            className="rounded p-1 text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                          >
                            <Flag className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="Block user locally"
                            onClick={() => toggleBlockUser(m.userId)}
                            className="rounded p-1 text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                          >
                            <Ban className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Jump to latest floating pill */}
        {!isAtBottom && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full border border-emerald-400/60 bg-[#0b1b15] px-3 py-1 text-[11px] font-bold text-emerald-200 shadow-lg hover:bg-emerald-500 hover:text-[#050d0a]"
          >
            <ArrowDown className="h-3 w-3" />
            <span>{unreadCount > 0 ? `${unreadCount} new` : 'Latest'}</span>
          </button>
        )}
      </div>

      {/* Typing indicator + status strip */}
      <div className="mt-1.5 flex min-h-4 items-center justify-between text-[10px] text-slate-400">
        <span>
          {typingCount > 0
            ? `${typingCount} fan${typingCount === 1 ? '' : 's'} typing…`
            : slowModeSeconds > 0
              ? `Slow mode: ${slowModeSeconds}s`
              : 'Moderated · 5 / 10s'}
        </span>
        <span className="tabular-nums">{text.length}/{MAX_CHAT_LEN}</span>
      </div>

      {notice && (
        <div role="status" className="mt-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
          {notice}
        </div>
      )}

      {error && (
        <div role="alert" className="mt-1.5 rounded-xl border border-red-500/45 bg-red-500/12 px-3 py-2 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* Reply preview bar */}
      {replyTo && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border-l-2 border-emerald-400 bg-[#091812] px-2.5 py-1.5 text-[11px] text-slate-300">
          <span className="truncate">
            Replying to <strong className="text-emerald-300">{replyTo.userName}</strong>: {replyTo.text}
          </span>
          <button type="button" onClick={() => setReplyTo(null)} className="text-slate-400 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* @mention autocomplete */}
      {mentionSuggestions.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1 rounded-lg border border-[#244335] bg-[#06100c] p-1.5">
          {mentionSuggestions.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setText((prev) => prev.replace(/@[A-Za-z0-9_]*$/, `@${name} `))}
              className="rounded bg-[#132a21] px-2 py-0.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
            >
              @{name}
            </button>
          ))}
        </div>
      )}

      {/* Lightweight inline emoji picker */}
      {emojiPickerOpen && (
        <div className="mt-1.5 flex flex-wrap gap-1 rounded-xl border border-[#244335] bg-[#06100c] p-2">
          {PICKER_EMOJIS.map((em) => (
            <button
              key={em}
              type="button"
              onClick={() => setText((prev) => (prev + em).slice(0, MAX_CHAT_LEN))}
              className="rounded p-1.5 text-base hover:bg-[#132a21]"
            >
              {em}
            </button>
          ))}
        </div>
      )}

      {user ? (
        <form onSubmit={handleSubmit} className="mt-2 flex min-w-0 gap-1.5">
          <button
            type="button"
            aria-label="Toggle emoji picker"
            onClick={() => setEmojiPickerOpen((prev) => !prev)}
            className="inline-flex min-h-11 min-w-10 shrink-0 items-center justify-center rounded-xl border border-[#244335] bg-[#06100c] text-slate-300 hover:border-emerald-400 hover:text-white"
          >
            <Smile className="h-4 w-4" />
          </button>
          <label htmlFor={inputId} className="visually-hidden">
            Chat message
          </label>
          <input
            id={inputId}
            type="text"
            maxLength={MAX_CHAT_LEN}
            value={text}
            disabled={slowCooldown > 0 || Boolean(disabledReason)}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError('');
              triggerTyping();
            }}
            onKeyDown={handleKeyDown}
            enterKeyHint="send"
            placeholder={
              slowCooldown > 0
                ? `Slow mode: wait ${slowCooldown}s…`
                : 'Write a message… (@ to mention)'
            }
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={sending || !text.trim() || slowCooldown > 0 || Boolean(disabledReason)}
            aria-label="Send chat message"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-3 text-[#050d0a] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#244335] bg-[#06100c] px-3.5 py-2.5 text-xs text-slate-300">
          <span>Sign in to join chat, react &amp; vote in polls.</span>
          <button
            type="button"
            onClick={openAuthModal}
            className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a] hover:bg-emerald-400"
          >
            Sign in
          </button>
        </div>
      )}
    </section>
  );
}
