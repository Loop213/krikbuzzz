import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AnnouncementBanner,
  BallMessage,
  ChatMessage,
  ConnectionStatus,
  FeatureFlags,
  InningsSummary,
  LeaderboardEntry,
  MaintenanceState,
  PinnedChatMessage,
  Poll,
  PredictionResultEvent,
} from '../types';

interface UseMatchSocketOptions {
  matchId: string;
  /** Initial seq to start WS replay from (waits until ready=true so we don't replay 3000+ old balls on fresh load) */
  ready: boolean;
  initialSince: number;
  onBall: (ball: BallMessage) => void;
  onCommentaryUpdate: (seq: number, commentary: string) => void;
  onChat: (msg: ChatMessage) => void;
  onChatHistory: (msgs: ChatMessage[]) => void;
  onChatReaction?: (event: { messageId: string; emoji: string; counts: Record<string, number> }) => void;
  onChatDelete?: (messageId: string) => void;
  onTyping?: (typingCount: number) => void;
  onPresence?: (onlineCount: number) => void;
  onMomentReaction?: (event: { emoji: string; count: number }) => void;
  onPoll?: (poll: Poll) => void;
  onPollResult?: (event: { pollId: string; counts: number[]; totalVotes: number; status: string }) => void;
  onLeaderboard: (entries: LeaderboardEntry[]) => void;
  onPredictionResult: (result: PredictionResultEvent) => void;
  onInningsSummary: (summary: InningsSummary) => void;
  onAnnouncement?: (ann: AnnouncementBanner) => void;
  onMaintenance?: (m: MaintenanceState) => void;
  onChatPinned?: (p: PinnedChatMessage | null) => void;
  onSlowMode?: (seconds: number) => void;
  onFeatureFlags?: (flags: FeatureFlags) => void;
}

export function useMatchSocket(opts: UseMatchSocketOptions) {
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [lastSeq, setLastSeq] = useState(0);

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const retryAttemptRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);
  const initializedRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const markSeqSeen = useCallback((seq: number) => {
    if (!Number.isFinite(seq) || seq <= 0) return;
    seenSeqsRef.current.add(seq);
    if (seenSeqsRef.current.size > 4000) {
      const oldest = Math.min(...seenSeqsRef.current);
      seenSeqsRef.current.delete(oldest);
    }
    if (seq > lastSeqRef.current) {
      lastSeqRef.current = seq;
      setLastSeq(seq);
    }
  }, []);

  const connect = useCallback(() => {
    if (unmountedRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setStatus('offline');
      return;
    }

    const rawWsBase = (import.meta.env.VITE_WS_URL || '').replace(/\/+$/, '');
    const rawApiBase = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
    let wsOrigin: string;
    if (rawWsBase) {
      wsOrigin = rawWsBase;
    } else if (rawApiBase) {
      wsOrigin = rawApiBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    } else {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      wsOrigin = `${protocol}//${window.location.host}`;
    }

    const since = lastSeqRef.current;
    const url = `${wsOrigin}/ws?matchId=${encodeURIComponent(optsRef.current.matchId)}&since=${since}`;

    setStatus(retryAttemptRef.current > 0 ? 'reconnecting' : 'connecting');

    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      if (unmountedRef.current) {
        ws.close();
        return;
      }
      retryAttemptRef.current = 0;
      setStatus('live');

      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20_000);
    };

    ws.onmessage = (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'ball') {
        const seq = Number(msg.seq);
        if (!Number.isFinite(seq)) return;
        // Client-side deduplication by seq
        if (seenSeqsRef.current.has(seq)) return;
        markSeqSeen(seq);
        optsRef.current.onBall(msg as unknown as BallMessage);
      } else if (type === 'commentary_update') {
        optsRef.current.onCommentaryUpdate(Number(msg.seq), String(msg.commentary || ''));
      } else if (type === 'chat') {
        optsRef.current.onChat(msg as unknown as ChatMessage);
      } else if (type === 'system') {
        optsRef.current.onChat({
          id: String(msg.id || ''),
          matchId: String(msg.matchId || ''),
          userId: 'system',
          userName: 'Match Centre',
          text: String(msg.text || ''),
          isSystem: true,
          createdAt: String(msg.createdAt || new Date().toISOString()),
        });
      } else if (type === 'chat_history') {
        optsRef.current.onChatHistory((msg.messages as ChatMessage[]) || []);
      } else if (type === 'chat_reaction') {
        optsRef.current.onChatReaction?.({
          messageId: String(msg.messageId || ''),
          emoji: String(msg.emoji || ''),
          counts: (msg.counts as Record<string, number>) || {},
        });
      } else if (type === 'chat_delete') {
        optsRef.current.onChatDelete?.(String(msg.messageId || ''));
      } else if (type === 'typing') {
        optsRef.current.onTyping?.(Number(msg.typingCount || 0));
      } else if (type === 'presence') {
        optsRef.current.onPresence?.(Number(msg.onlineCount || 0));
      } else if (type === 'moment_reaction') {
        optsRef.current.onMomentReaction?.({
          emoji: String(msg.emoji || ''),
          count: Number(msg.count || 0),
        });
      } else if (type === 'poll') {
        if (msg.poll) optsRef.current.onPoll?.(msg.poll as Poll);
      } else if (type === 'poll_result') {
        optsRef.current.onPollResult?.({
          pollId: String(msg.pollId || ''),
          counts: (msg.counts as number[]) || [],
          totalVotes: Number(msg.totalVotes || 0),
          status: String(msg.status || 'open'),
        });
      } else if (type === 'leaderboard') {
        optsRef.current.onLeaderboard((msg.leaderboard as LeaderboardEntry[]) || []);
      } else if (type === 'prediction_result') {
        optsRef.current.onPredictionResult(msg as unknown as PredictionResultEvent);
      } else if (type === 'innings_summary') {
        optsRef.current.onInningsSummary(msg as unknown as InningsSummary);
      } else if (type === 'announcement') {
        optsRef.current.onAnnouncement?.({
          id: String(msg.id || ''),
          title: String(msg.title || ''),
          message: String(msg.message || ''),
          level: String(msg.level || 'info'),
          expiresAt: String(msg.expiresAt || ''),
        });
      } else if (type === 'maintenance') {
        optsRef.current.onMaintenance?.({
          enabled: Boolean(msg.enabled),
          message: String(msg.message || ''),
        });
      } else if (type === 'chat_pinned') {
        optsRef.current.onChatPinned?.((msg.message as PinnedChatMessage) || null);
      } else if (type === 'slow_mode') {
        optsRef.current.onSlowMode?.(Number(msg.seconds || 0));
      } else if (type === 'feature_flags') {
        optsRef.current.onFeatureFlags?.(msg.flags as unknown as FeatureFlags);
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };

    ws.onclose = () => {
      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (unmountedRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('offline');
        return;
      }
      setStatus('reconnecting');
      const attempt = retryAttemptRef.current;
      retryAttemptRef.current += 1;
      // Fast reconnect with capped exponential backoff (350ms -> max 5s) + jitter
      const delay = Math.min(5_000, 350 * Math.pow(1.5, attempt)) + Math.floor(Math.random() * 200);
      reconnectTimerRef.current = window.setTimeout(connect, delay);
    };
  }, [markSeqSeen]);

  // Connect once initial REST hydration finishes so we start near the live edge instead of replaying thousands of old balls
  useEffect(() => {
    if (!opts.ready || initializedRef.current) return;
    initializedRef.current = true;
    unmountedRef.current = false;

    if (opts.initialSince > lastSeqRef.current) {
      lastSeqRef.current = opts.initialSince;
      setLastSeq(opts.initialSince);
    }

    connect();

    const handleOnline = () => {
      retryAttemptRef.current = 0;
      if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) {
        connect();
      }
    };
    const handleOffline = () => {
      setStatus('offline');
      wsRef.current?.close();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      wsRef.current?.close();
    };
  }, [opts.ready, opts.initialSince, connect]);

  const reconnectNow = useCallback(() => {
    retryAttemptRef.current = 0;
    if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
    wsRef.current?.close();
    connect();
  }, [connect]);

  const sendTyping = useCallback((isTyping: boolean) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'typing', isTyping }));
    }
  }, []);

  const sendMomentReaction = useCallback((emoji: '🔥' | '👏' | '😮' | '❤️') => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'moment_reaction', emoji }));
    }
  }, []);

  return { status, lastSeq, markSeqSeen, reconnectNow, sendTyping, sendMomentReaction };
}
