import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallMessage,
  ChatMessage,
  ConnectionStatus,
  InningsSummary,
  LeaderboardEntry,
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
  onLeaderboard: (entries: LeaderboardEntry[]) => void;
  onPredictionResult: (result: PredictionResultEvent) => void;
  onInningsSummary: (summary: InningsSummary) => void;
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
      } else if (type === 'chat_history') {
        optsRef.current.onChatHistory((msg.messages as ChatMessage[]) || []);
      } else if (type === 'leaderboard') {
        optsRef.current.onLeaderboard((msg.leaderboard as LeaderboardEntry[]) || []);
      } else if (type === 'prediction_result') {
        optsRef.current.onPredictionResult(msg as unknown as PredictionResultEvent);
      } else if (type === 'innings_summary') {
        optsRef.current.onInningsSummary(msg as unknown as InningsSummary);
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
      // Exponential backoff capped at 10s with small jitter
      const delay = Math.min(10_000, 600 * Math.pow(1.6, attempt)) + Math.floor(Math.random() * 250);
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

  return { status, lastSeq, markSeqSeen, reconnectNow };
}
