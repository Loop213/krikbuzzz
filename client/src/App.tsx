import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { api } from './api/client';
import { useMatchSocket } from './hooks/useMatchSocket';
import { Header } from './components/Header';
import { AuthModal } from './components/AuthModal';
import { Scoreboard } from './components/Scoreboard';
import { FullScorecard } from './components/FullScorecard';
import { BallFeed } from './components/BallFeed';
import { PredictionCard } from './components/PredictionCard';
import { Leaderboard } from './components/Leaderboard';
import { FanChat } from './components/FanChat';
import { AskMatch } from './components/AskMatch';
import { InningsSummaryBanner } from './components/InningsSummaryBanner';
import { AdminControls } from './components/AdminControls';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { MatchArchive } from './components/MatchArchive';
import { MobileMiniScoreBar } from './components/MobileMiniScoreBar';
import { AlertTriangle, Megaphone, X } from 'lucide-react';
import type {
  AnnouncementBanner,
  BallMessage,
  ChatMessage,
  FeatureFlags,
  InningsSummary,
  LeaderboardEntry,
  MaintenanceState,
  PinnedChatMessage,
  Poll,
  PredictionResultEvent,
  ScoreboardView,
  UserPrediction,
} from './types';

const MATCH_ID = 'demo';
const OFFLINE_CACHE_KEY = 'krikbuzz_offline_scoreboard_v1';
const RESULT_BANNER_TTL_MS = 6000;
const SCOREBOARD_MIN_REFRESH_MS = 10_000;

function MatchCentre() {
  const { user } = useAuth();
  const [scoreboard, setScoreboard] = useState<ScoreboardView | null>(() => {
    try {
      const saved = localStorage.getItem(OFFLINE_CACHE_KEY);
      return saved ? (JSON.parse(saved) as ScoreboardView) : null;
    } catch {
      return null;
    }
  });
  const [balls, setBalls] = useState<BallMessage[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<UserPrediction[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [lastResult, setLastResult] = useState<PredictionResultEvent | null>(null);
  const [announcements, setAnnouncements] = useState<AnnouncementBanner[]>([]);
  const [dismissedAnnIds, setDismissedAnnIds] = useState<Set<string>>(new Set());
  const [maintenance, setMaintenance] = useState<MaintenanceState>({ enabled: false, message: '' });
  const [featureFlags, setFeatureFlags] = useState<FeatureFlags>({
    voiceAsk: true,
    pwaBanner: true,
    inningsSummary: true,
    announcements: true,
    chat: true,
    predictions: true,
  });
  const [pinnedChat, setPinnedChat] = useState<PinnedChatMessage | null>(null);
  const [slowModeSeconds, setSlowModeSeconds] = useState(0);
  const [onlineCount, setOnlineCount] = useState(0);
  const [typingCount, setTypingCount] = useState(0);
  const [momentCounts, setMomentCounts] = useState<Record<string, number>>({});
  const [polls, setPolls] = useState<Poll[]>([]);
  const [adminOpen, setAdminOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [wsReady, setWsReady] = useState(false);
  const [initialWsSince, setInitialWsSince] = useState(0);
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');

  const scoreboardRefreshTimerRef = useRef<number | null>(null);
  const lastScoreboardFetchAtRef = useRef<number>(0);
  const gapFillInFlightRef = useRef<boolean>(false);
  const resultClearTimerRef = useRef<number | null>(null);
  const latestSeqRef = useRef<number>(0);
  const lastCycleRef = useRef<number>(0);

  const persistOfflineScoreboard = useCallback((sb: ScoreboardView) => {
    try {
      localStorage.setItem(OFFLINE_CACHE_KEY, JSON.stringify(sb));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const refreshScoreboard = useCallback(async () => {
    lastScoreboardFetchAtRef.current = Date.now();
    try {
      const sb = await api.getScoreboard(MATCH_ID);
      setScoreboard(sb);
      setError('');
      persistOfflineScoreboard(sb);
    } catch {
      // keep cached/last scoreboard on transient errors
    }
  }, [persistOfflineScoreboard]);

  const scheduleScoreboardRefresh = useCallback((force = false) => {
    const elapsed = Date.now() - lastScoreboardFetchAtRef.current;
    // WebSocket delivers live balls directly; throttle REST /scoreboard refreshes to avoid 100-user bursts
    if (!force && elapsed < SCOREBOARD_MIN_REFRESH_MS) return;
    if (scoreboardRefreshTimerRef.current) return;
    scoreboardRefreshTimerRef.current = window.setTimeout(() => {
      scoreboardRefreshTimerRef.current = null;
      void refreshScoreboard();
    }, force ? 200 : 500);
  }, [refreshScoreboard]);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [matchData, lbData, pollsRes] = await Promise.all([
        api.getMatch(MATCH_ID),
        api.getLeaderboard(MATCH_ID),
        api.getActivePolls(MATCH_ID).catch(() => ({ polls: [] as Poll[] })),
      ]);
      setScoreboard(matchData.scoreboard);
      persistOfflineScoreboard(matchData.scoreboard);
      setSummaries(matchData.summaries || []);
      setLeaderboard(lbData);
      setPolls(pollsRes.polls || []);

      // Hydrate recent deliveries immediately on first paint so WS starts near the live edge
      // instead of replaying thousands of old balls on every fresh page load
      const latestSeq = matchData.scoreboard.lastSeq || 0;
      const recentSince = Math.max(0, latestSeq - 40);
      try {
        const res = await api.getBalls(MATCH_ID, recentSince);
        const sorted = [...res.balls].sort((a, b) => a.seq - b.seq);
        setBalls((prev) => {
          const bySeq = new Map<number, BallMessage>();
          for (const b of prev) bySeq.set(b.seq, b);
          for (const b of sorted) bySeq.set(b.seq, b);
          const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
          return merged.length > 150 ? merged.slice(merged.length - 150) : merged;
        });
        const hydratedMax = sorted.length > 0 ? sorted[sorted.length - 1].seq : latestSeq;
        // Replay a tiny 1-ball overlap margin so dedupe handles any race cleanly
        const startSince = Math.max(0, hydratedMax - 1);
        latestSeqRef.current = Math.max(latestSeqRef.current, hydratedMax);
        setInitialWsSince(startSince);
      } catch {
        setInitialWsSince(recentSince);
      } finally {
        setWsReady(true);
      }
    } catch {
      setError('Unable to reach match server. Showing last cached scorecard if available.');
      setWsReady(true);
    } finally {
      setLoading(false);
    }
  }, [persistOfflineScoreboard]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    if (!user) {
      setMyPredictions([]);
      return;
    }
    api
      .getMyPredictions(MATCH_ID)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {});
  }, [user]);

  // Refresh user's predictions & clear stale result/summaries/chat whenever matchCycle changes
  const activeCycle = scoreboard?.matchCycle;
  useEffect(() => {
    if (activeCycle === undefined) return;
    const cycleChanged = lastCycleRef.current !== 0 && lastCycleRef.current !== activeCycle;
    lastCycleRef.current = activeCycle;
    setLastResult((prev) => (prev && prev.matchCycle === activeCycle ? prev : null));
    if (cycleChanged) {
      setChatMessages((prev) => prev.filter((m) => m.matchCycle === activeCycle));
    }
    if (user) {
      api
        .getMyPredictions(MATCH_ID)
        .then((res) => setMyPredictions(res.predictions))
        .catch(() => {});
    }
  }, [activeCycle, user]);

  useEffect(() => {
    return () => {
      if (resultClearTimerRef.current) window.clearTimeout(resultClearTimerRef.current);
      if (scoreboardRefreshTimerRef.current) window.clearTimeout(scoreboardRefreshTimerRef.current);
    };
  }, []);

  const handleBall = useCallback(
    (ball: BallMessage) => {
      const prevSeq = latestSeqRef.current;
      // Client gap-fill: if seq jumped ahead, immediately fetch missed balls so commentary never skips!
      if (prevSeq > 0 && ball.seq > prevSeq + 1 && !gapFillInFlightRef.current) {
        gapFillInFlightRef.current = true;
        api
          .getBalls(MATCH_ID, prevSeq)
          .then((res) => {
            if (!res.balls.length) return;
            setBalls((prev) => {
              const bySeq = new Map<number, BallMessage>();
              for (const b of prev) bySeq.set(b.seq, b);
              for (const b of res.balls) bySeq.set(b.seq, b);
              const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
              return merged.length > 150 ? merged.slice(merged.length - 150) : merged;
            });
            const maxFilled = res.balls[res.balls.length - 1].seq;
            if (maxFilled > latestSeqRef.current) latestSeqRef.current = maxFilled;
          })
          .catch(() => {})
          .finally(() => {
            gapFillInFlightRef.current = false;
          });
      }

      if (ball.seq > latestSeqRef.current) {
        latestSeqRef.current = ball.seq;
      }
      // Server IS reachable if we're receiving live balls — clear any stale offline banner!
      setError('');
      setBalls((prev) => {
        if (prev.some((b) => b.seq === ball.seq)) return prev;
        const next = [...prev, ball].sort((a, b) => a.seq - b.seq);
        return next.length > 150 ? next.slice(next.length - 150) : next;
      });

      // Auto-hide stale End-of-Over banner the moment play moves into the next over!
      setLastResult((prev) => {
        if (!prev) return null;
        if (prev.matchCycle !== ball.matchCycle || prev.innings !== ball.innings || ball.over > prev.over) {
          return null;
        }
        return prev;
      });

      setScoreboard((prev) => {
        const oversLimit = prev?.oversLimit || 20;
        const nextOver =
          ball.inningsEnded || ball.matchEnded
            ? null
            : ball.over + 1 <= oversLimit
              ? ball.over + 1
              : null;

        if (!prev) {
          const bootstrapped: ScoreboardView = {
            matchId: ball.matchId,
            title: `${ball.battingTeam} vs ${ball.bowlingTeam}`,
            teamA: ball.battingTeam,
            teamB: ball.bowlingTeam,
            teamAShort: ball.battingTeam.slice(0, 3).toUpperCase(),
            teamBShort: ball.bowlingTeam.slice(0, 3).toUpperCase(),
            oversLimit,
            status: 'live',
            matchCycle: ball.matchCycle,
            innings: ball.innings,
            lastSeq: ball.seq,
            battingTeam: ball.battingTeam,
            bowlingTeam: ball.bowlingTeam,
            totalRuns: ball.totalRuns,
            totalWickets: ball.totalWickets,
            legalBalls: 0,
            oversCompleted: ball.oversCompleted,
            runRate: ball.runRate,
            target: ball.target,
            requiredRunRate: ball.requiredRunRate,
            runsNeeded: ball.target !== null ? Math.max(0, ball.target - ball.totalRuns) : null,
            ballsRemaining: null,
            currentOver: ball.over,
            nextPredictionOver: nextOver,
            predictionOverOpen: nextOver !== null,
            striker: {
              name: ball.batsman,
              runs: 0,
              balls: 0,
              fours: 0,
              sixes: 0,
              strikeRate: 0,
              isOut: false,
              dismissal: null,
              isOnStrike: true,
              battingOrder: 1,
            },
            nonStriker: {
              name: ball.nonStriker,
              runs: 0,
              balls: 0,
              fours: 0,
              sixes: 0,
              strikeRate: 0,
              isOut: false,
              dismissal: null,
              isOnStrike: false,
              battingOrder: 2,
            },
            currentBowler: {
              name: ball.bowler,
              legalBalls: 0,
              overs: '0.0',
              runsConceded: 0,
              wickets: 0,
              wides: 0,
              noBalls: 0,
              economy: 0,
              isCurrent: true,
            },
            batsmen: [],
            bowlers: [],
            extras: { total: 0, wides: 0, noBalls: 0 },
            partnership: { runs: 0, balls: 0 },
            innings1: null,
            matchEnded: ball.matchEnded,
            winner: ball.winner,
            statusText:
              ball.matchEnded && ball.winner
                ? ball.winner === 'Tie'
                  ? 'Match tied!'
                  : `${ball.winner} won!`
                : `Innings ${ball.innings} · ${ball.battingTeam} batting`,
          };
          persistOfflineScoreboard(bootstrapped);
          return bootstrapped;
        }

        const updated: ScoreboardView = {
          ...prev,
          matchCycle: ball.matchCycle,
          innings: ball.innings,
          currentOver: ball.over,
          nextPredictionOver: nextOver,
          predictionOverOpen: nextOver !== null,
          lastSeq: Math.max(prev.lastSeq, ball.seq),
          battingTeam: ball.battingTeam,
          bowlingTeam: ball.bowlingTeam,
          totalRuns: ball.totalRuns,
          totalWickets: ball.totalWickets,
          oversCompleted: ball.oversCompleted,
          runRate: ball.runRate,
          target: ball.target,
          requiredRunRate: ball.requiredRunRate,
          matchEnded: ball.matchEnded,
          winner: ball.winner,
        };
        persistOfflineScoreboard(updated);
        return updated;
      });

      // Clear summaries from older cycles when new cycle starts
      setSummaries((prev) =>
        prev.filter((s) => s.matchCycle === undefined || s.matchCycle === ball.matchCycle)
      );

      // Polite screen-reader announcements for meaningful score events
      if (ball.wicket) {
        setAnnouncement(
          `Wicket! ${ball.batsman} is out. ${ball.battingTeam} ${ball.totalRuns} for ${ball.totalWickets} after ${ball.oversCompleted} overs.`
        );
      } else if (ball.batRuns === 6) {
        setAnnouncement(
          `Six by ${ball.batsman}! Score ${ball.totalRuns} for ${ball.totalWickets}.`
        );
      } else if (ball.batRuns === 4) {
        setAnnouncement(`Four by ${ball.batsman}!`);
      } else if (ball.legalBall && ball.ballInOver === 6) {
        setAnnouncement(
          `End of over ${ball.over}. ${ball.battingTeam} ${ball.totalRuns} for ${ball.totalWickets}.`
        );
      }

      const needsFullRefresh =
        ball.wicket ||
        ball.inningsEnded ||
        ball.matchEnded ||
        (ball.legalBall && ball.ballInOver === 6);
      scheduleScoreboardRefresh(needsFullRefresh);
    },
    [persistOfflineScoreboard, scheduleScoreboardRefresh]
  );

  const handleCommentaryUpdate = useCallback((seq: number, commentary: string) => {
    setBalls((prev) => prev.map((b) => (b.seq === seq ? { ...b, commentary } : b)));
  }, []);

  const handleChat = useCallback((msg: ChatMessage) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      const next = [...prev, msg];
      return next.length > 100 ? next.slice(next.length - 100) : next;
    });
  }, []);

  const handleChatHistory = useCallback((msgs: ChatMessage[]) => {
    setChatMessages(msgs);
  }, []);

  const handleChatReaction = useCallback(
    (evt: { messageId: string; emoji: string; counts: Record<string, number> }) => {
      setChatMessages((prev) =>
        prev.map((m) => (m.id === evt.messageId ? { ...m, reactions: evt.counts } : m))
      );
    },
    []
  );

  const handleChatDelete = useCallback((messageId: string) => {
    setChatMessages((prev) => prev.filter((m) => m.id !== messageId));
  }, []);

  const handlePrependOlderChat = useCallback((older: ChatMessage[]) => {
    setChatMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const uniqueOlder = older.filter((m) => !seen.has(m.id));
      return [...uniqueOlder, ...prev];
    });
  }, []);

  const handlePollUpdated = useCallback((poll: Poll) => {
    setPolls((prev) => {
      const filtered = prev.filter((p) => p.id !== poll.id);
      return [poll, ...filtered].slice(0, 3);
    });
  }, []);

  const handleLeaderboard = useCallback((entries: LeaderboardEntry[]) => {
    setLeaderboard(entries);
  }, []);

  const handlePredictionResult = useCallback(
    (result: PredictionResultEvent) => {
      setLastResult(result);
      if (resultClearTimerRef.current) window.clearTimeout(resultClearTimerRef.current);
      resultClearTimerRef.current = window.setTimeout(() => {
        setLastResult(null);
      }, RESULT_BANNER_TTL_MS);

      if (user) {
        api
          .getMyPredictions(MATCH_ID)
          .then((res) => setMyPredictions(res.predictions))
          .catch(() => {});
      }
    },
    [user]
  );

  const handleInningsSummary = useCallback((summary: InningsSummary) => {
    setSummaries((prev) => {
      const filtered = prev.filter((s) => s.innings !== summary.innings);
      return [...filtered, summary];
    });
  }, []);

  const { status, lastSeq, markSeqSeen, reconnectNow, sendTyping, sendMomentReaction } = useMatchSocket({
    matchId: MATCH_ID,
    ready: wsReady,
    initialSince: initialWsSince,
    onBall: handleBall,
    onCommentaryUpdate: handleCommentaryUpdate,
    onChat: handleChat,
    onChatHistory: handleChatHistory,
    onChatReaction: handleChatReaction,
    onChatDelete: handleChatDelete,
    onTyping: (count) => setTypingCount(count),
    onPresence: (count) => setOnlineCount(count),
    onMomentReaction: (evt) =>
      setMomentCounts((prev) => ({ ...prev, [evt.emoji]: evt.count })),
    onPoll: handlePollUpdated,
    onPollResult: (evt) =>
      setPolls((prev) =>
        prev.map((p) =>
          p.id === evt.pollId
            ? { ...p, counts: evt.counts, totalVotes: evt.totalVotes, status: evt.status }
            : p
        )
      ),
    onLeaderboard: handleLeaderboard,
    onPredictionResult: handlePredictionResult,
    onInningsSummary: handleInningsSummary,
    onAnnouncement: (ann) => {
      setAnnouncements((prev) => {
        if (prev.some((a) => a.id === ann.id)) return prev;
        return [ann, ...prev].slice(0, 3);
      });
    },
    onMaintenance: (m) => setMaintenance(m),
    onChatPinned: (p) => setPinnedChat(p),
    onSlowMode: (s) => setSlowModeSeconds(s),
    onFeatureFlags: (f) => setFeatureFlags((prev) => ({ ...prev, ...f })),
  });

  // Slow fallback polling: only runs when WebSocket is NOT live (e.g. proxy blocking WS),
  // polling every 15s instead of 2.5s so 100 concurrent clients never storm the API.
  useEffect(() => {
    if (!wsReady || status === 'live') return;

    let cancelled = false;
    const poll = async () => {
      try {
        const [ballsRes, sb, lb] = await Promise.all([
          api.getBalls(MATCH_ID, latestSeqRef.current),
          api.getScoreboard(MATCH_ID),
          api.getLeaderboard(MATCH_ID),
        ]);
        if (cancelled) return;
        for (const ball of ballsRes.balls) {
          markSeqSeen(ball.seq);
          handleBall(ball);
        }
        setScoreboard(sb);
        persistOfflineScoreboard(sb);
        setLeaderboard(lb);
        setError('');
      } catch {
        // transient network error; retry on next tick
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 15_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [wsReady, status, markSeqSeen, handleBall, persistOfflineScoreboard]);

  // Deliveries for the current active over strip
  const recentOverBalls = useMemo(() => {
    if (balls.length === 0) return [];
    const latest = balls[balls.length - 1];
    return balls
      .filter(
        (b) =>
          b.matchCycle === latest.matchCycle &&
          b.innings === latest.innings &&
          b.over === latest.over
      )
      .sort((a, b) => a.seq - b.seq);
  }, [balls]);

  if (archiveOpen) {
    return <MatchArchive onClose={() => setArchiveOpen(false)} />;
  }

  if (adminOpen && user && ['moderator', 'admin', 'super_admin'].includes(user.role)) {
    return <AdminDashboard onClose={() => setAdminOpen(false)} />;
  }

  const visibleAnnouncements = featureFlags.announcements
    ? announcements.filter((a) => !dismissedAnnIds.has(a.id) && (!a.expiresAt || new Date(a.expiresAt).getTime() > Date.now()))
    : [];

  const chatDisabledReason = maintenance.enabled
    ? maintenance.message || 'Chat is paused during maintenance.'
    : !featureFlags.chat
      ? 'Fan chat is currently disabled by an admin.'
      : null;

  const predDisabledReason = maintenance.enabled
    ? maintenance.message || 'Predictions are paused during maintenance.'
    : !featureFlags.predictions
      ? 'Predictions are currently disabled by an admin.'
      : null;

  return (
    <div className="flex min-h-dvh flex-col overflow-x-clip">
      <Header
        status={status}
        lastSeq={lastSeq}
        onRetry={reconnectNow}
        onOpenAdmin={() => setAdminOpen(true)}
        onOpenArchive={() => setArchiveOpen(true)}
      />

      {/* Centralized polite screen-reader announcer */}
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <main
        id="main-content"
        className="mx-auto w-full max-w-[1800px] flex-1 px-4 py-5 pb-24 md:px-6 lg:py-6 lg:pb-8"
      >
        {maintenance.enabled && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2.5 rounded-2xl border border-yellow-500/45 bg-yellow-500/12 px-4 py-3 text-sm text-yellow-100"
          >
            <AlertTriangle className="h-5 w-5 shrink-0 text-yellow-300" aria-hidden="true" />
            <span>{maintenance.message || 'Maintenance mode active. Live scores continue.'}</span>
          </div>
        )}

        {visibleAnnouncements.map((a) => (
          <div
            key={a.id}
            role="status"
            className={`mb-4 flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${
              a.level === 'warning'
                ? 'border-yellow-500/45 bg-yellow-500/12 text-yellow-100'
                : a.level === 'success'
                  ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-100'
                  : 'border-blue-500/45 bg-blue-500/12 text-blue-100'
            }`}
          >
            <div className="flex items-start gap-2.5">
              <Megaphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <strong className="font-bold">{a.title}</strong>
                <p className="text-xs opacity-90">{a.message}</p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss announcement"
              onClick={() => setDismissedAnnIds((prev) => new Set(prev).add(a.id))}
              className="rounded p-1 opacity-75 hover:opacity-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ))}
        {error && (
          <div
            role="alert"
            className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadInitial()}
              className="inline-flex min-h-11 items-center rounded-xl border border-red-400/50 px-4 text-xs font-bold hover:bg-red-500/20"
            >
              Retry
            </button>
          </div>
        )}

        <div className="mb-5">
          <AdminControls matchId={MATCH_ID} />
        </div>

        {/* Full-width 12-column responsive layout:
            Mobile (< lg): flex column with explicit exact order
            Desktop (>= lg): 12-col grid (Left 8 cols main | Right 4 cols sticky sidebar) */}
        <div className="flex min-w-0 flex-col gap-4 sm:gap-5 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6">
          {/* Desktop Left Column (8 cols): Scoreboard, Innings Summary, Commentary, Full Scorecard */}
          <div className="contents lg:col-span-8 lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
            <div className="order-1 min-w-0 lg:order-none">
              <Scoreboard
                scoreboard={scoreboard}
                recentOverBalls={recentOverBalls}
                loading={loading}
              />
            </div>

            {featureFlags.inningsSummary && summaries.length > 0 && (
              <div className="order-2 min-w-0 lg:order-none">
                <InningsSummaryBanner summaries={summaries} />
              </div>
            )}

            <div className="order-4 min-w-0 lg:order-none">
              <BallFeed balls={balls} loading={loading} />
            </div>

            <div className="order-5 min-w-0 lg:order-none">
              <FullScorecard scoreboard={scoreboard} loading={loading} />
            </div>
          </div>

          {/* Desktop Right Sticky Sidebar (4 cols): Prediction, Leaderboard, Ask, Chat */}
          <aside
            aria-label="Fan predictions, leaderboard, Q&A and chat"
            className="contents lg:sticky lg:top-[84px] lg:col-span-4 lg:flex lg:min-w-0 lg:max-h-[calc(100dvh-100px)] lg:flex-col lg:gap-5 lg:overflow-y-auto lg:pr-1 kb-scroll"
          >
            <div className="order-3 min-w-0 lg:order-none">
              <PredictionCard
                matchId={MATCH_ID}
                scoreboard={scoreboard}
                myPredictions={myPredictions}
                lastResult={lastResult}
                disabledReason={predDisabledReason}
                onDismissResult={() => {
                  if (resultClearTimerRef.current) window.clearTimeout(resultClearTimerRef.current);
                  setLastResult(null);
                }}
                onPredictionCreated={(pred) =>
                  setMyPredictions((prev) => [pred, ...prev])
                }
              />
            </div>

            <div className="order-6 min-w-0 lg:order-none">
              <Leaderboard entries={leaderboard} loading={loading} />
            </div>

            <div className="order-7 min-w-0 lg:order-none">
              <AskMatch
                matchId={MATCH_ID}
                matchSituationKey={`${scoreboard?.innings || 1}-${scoreboard?.totalWickets || 0}-${scoreboard?.currentOver || 0}`}
              />
            </div>

            <div className="order-8 min-w-0 lg:order-none">
              <FanChat
                matchId={MATCH_ID}
                messages={chatMessages}
                pinnedMessage={pinnedChat}
                slowModeSeconds={slowModeSeconds}
                onlineCount={onlineCount}
                typingCount={typingCount}
                momentCounts={momentCounts}
                polls={polls}
                disabledReason={chatDisabledReason}
                onTyping={sendTyping}
                onMomentReaction={sendMomentReaction}
                onPrependOlder={handlePrependOlderChat}
                onPollUpdated={handlePollUpdated}
              />
            </div>
          </aside>
        </div>
      </main>

      <footer className="mt-4 border-t border-[#1a3026] bg-[#050d0a] px-4 py-5 pb-20 text-center text-xs text-slate-400 lg:pb-5">
        Krikbuzz Live · Historical data: Cricsheet.org (ODC-BY) · Built by Vivek Kumar
      </footer>

      <MobileMiniScoreBar scoreboard={scoreboard} />
      <AuthModal />
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <MatchCentre />
    </AuthProvider>
  );
}

export default App;
