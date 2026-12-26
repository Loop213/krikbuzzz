import { WebSocketServer, WebSocket } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { prisma } from '../db/prisma.js';
import { getSetting } from './settings.js';
import { apiCache } from './cache.js';

const MAX_WS_BUFFERED_BYTES = 1_048_576; // 1 MB backpressure cap per slow client

export type WsOutgoingMessage =
  | ({ type: 'ball'; seq: number } & Record<string, unknown>)
  | { type: 'commentary_update'; matchId: string; seq: number; commentary: string }
  | {
      type: 'chat';
      id: string;
      matchId: string;
      userId: string;
      userName: string;
      text: string;
      replyToId?: string | null;
      replyToPreview?: { userName: string; text: string } | null;
      badge?: string | null;
      isSystem?: boolean;
      reactions?: Record<string, number>;
      createdAt: string;
    }
  | {
      type: 'system';
      id: string;
      matchId: string;
      text: string;
      isSystem: true;
      createdAt: string;
    }
  | {
      type: 'chat_reaction';
      matchId: string;
      messageId: string;
      emoji: string;
      counts: Record<string, number>;
      userId: string;
      action: 'added' | 'removed';
    }
  | { type: 'chat_delete'; matchId: string; messageId: string }
  | { type: 'moment_reaction'; matchId: string; emoji: string; count: number }
  | { type: 'typing'; matchId: string; typingCount: number }
  | { type: 'presence'; matchId: string; onlineCount: number }
  | { type: 'poll'; matchId: string; poll: Record<string, unknown> }
  | { type: 'poll_result'; matchId: string; pollId: string; counts: number[]; totalVotes: number; status: string }
  | {
      type: 'chat_history';
      matchId: string;
      messages: Array<Record<string, unknown>>;
    }
  | { type: 'chat_pinned'; matchId: string; message: { id: string; userName: string; text: string } | null }
  | { type: 'slow_mode'; matchId: string; seconds: number }
  | { type: 'leaderboard'; matchId: string; leaderboard: Array<Record<string, unknown>> }
  | {
      type: 'prediction_result';
      matchId: string;
      matchCycle: number;
      innings: number;
      over: number;
      actualRuns: number;
      actualBucket: string;
      results: Array<{ userId: string; bucket: string; pointsAwarded: number }>;
    }
  | {
      type: 'innings_summary';
      matchId: string;
      matchCycle: number;
      innings: number;
      battingTeam: string;
      totalRuns: number;
      totalWickets: number;
      oversCompleted: string;
      highlights: string[];
    }
  | {
      type: 'announcement';
      id: string;
      title: string;
      message: string;
      level: 'info' | 'warning' | 'success';
      expiresAt: string;
    }
  | { type: 'maintenance'; enabled: boolean; message: string }
  | { type: 'feature_flags'; flags: Record<string, boolean> }
  | { type: 'replay_complete'; matchId: string; replayedCount: number; lastSeq: number }
  | { type: 'error'; error: string }
  | { type: 'pong'; ts: number };

interface ManagedClient {
  id: string;
  ws: WebSocket;
  matchId: string;
  state: 'replaying' | 'live';
  buffer: WsOutgoingMessage[];
  lastSentSeq: number;
  isAlive: boolean;
  lastTypingAt: number;
  lastMomentAt: number;
}

class MatchWsHub {
  private wss: WebSocketServer | null = null;
  private clientsByMatch = new Map<string, Set<ManagedClient>>();
  private typingByMatch = new Map<string, Map<string, number>>(); // matchId -> clientId -> expiresAt
  private momentCounts = new Map<string, Map<string, number>>(); // matchId -> emoji -> count
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private clientSeq = 0;
  private readonly heartbeatIntervalMs = 25_000;

  attach(server: HttpServer): void {
    if (this.wss) return;

    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
        if (url.pathname !== '/ws') {
          socket.destroy();
          return;
        }
        this.wss!.handleUpgrade(req, socket, head, (ws) => {
          this.wss!.emit('connection', ws, req);
        });
      } catch {
        socket.destroy();
      }
    });

    this.wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req);
    });

    this.heartbeatTimer = setInterval(() => {
      this.runHeartbeat();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private async handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const matchId = (url.searchParams.get('matchId') || 'demo').trim();
    const rawSince = url.searchParams.get('since');
    const parsedSince = rawSince !== null ? Number(rawSince) : 0;
    const since = Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.floor(parsedSince) : 0;

    this.clientSeq += 1;
    const client: ManagedClient = {
      id: `c${this.clientSeq}`,
      ws,
      matchId,
      state: 'replaying',
      buffer: [],
      lastSentSeq: since,
      isAlive: true,
      lastTypingAt: 0,
      lastMomentAt: 0,
    };

    let room = this.clientsByMatch.get(matchId);
    if (!room) {
      room = new Set();
      this.clientsByMatch.set(matchId, room);
    }
    room.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      client.isAlive = true;
      try {
        const msg = JSON.parse(data.toString());
        if (!msg) return;
        if (msg.type === 'ping') {
          this.safeSend(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
        } else if (msg.type === 'typing') {
          // Never stored in DB; throttled & auto-expires after 3s
          const now = Date.now();
          if (msg.isTyping && now - client.lastTypingAt < 800) return;
          client.lastTypingAt = now;
          this.updateTyping(matchId, client.id, Boolean(msg.isTyping));
        } else if (msg.type === 'moment_reaction') {
          const emoji = String(msg.emoji || '');
          if (emoji !== '🔥' && emoji !== '👏' && emoji !== '😮' && emoji !== '❤️') return;
          const now = Date.now();
          if (now - client.lastMomentAt < 600) return; // anti-flood throttle
          client.lastMomentAt = now;
          let mMap = this.momentCounts.get(matchId);
          if (!mMap) {
            mMap = new Map();
            this.momentCounts.set(matchId, mMap);
          }
          const nextCount = (mMap.get(emoji) || 0) + 1;
          mMap.set(emoji, nextCount);
          this.broadcast(matchId, { type: 'moment_reaction', matchId, emoji, count: nextCount });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      this.removeClient(client);
    });

    ws.on('error', () => {
      this.removeClient(client);
    });

    try {
      // Cache match metadata briefly (2s) with single-flight coalescing to survive 100+ WS burst connects
      const match = await apiCache.getOrSet(`match:${matchId}:wsmeta`, 2000, async () =>
        prisma.match.findUnique({
          where: { id: matchId },
          select: { id: true, currentCycle: true },
        })
      );

      if (!match) {
        this.safeSend(ws, JSON.stringify({ type: 'error', error: `Match '${matchId}' not found` }));
        ws.close(1008, 'Match not found');
        return;
      }

      // Broadcast updated online presence count
      this.broadcastPresence(matchId);

      // Replay missed balls with seq > since in ascending order
      const missedBalls = await prisma.ball.findMany({
        where: { matchId, seq: { gt: since } },
        orderBy: { seq: 'asc' },
      });

      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      for (const ball of missedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        const payload = this.formatBallMessage(ball);
        this.safeSend(ws, JSON.stringify(payload));
        if (ball.seq > client.lastSentSeq) {
          client.lastSentSeq = ball.seq;
        }
      }

      // Cache initial WS join bundle (chat history for current cycle, pinned, announcements) for 2s
      // so 100 simultaneous connects execute only 1 DB load instead of 500 queries!
      if (ws.readyState === WebSocket.OPEN) {
        const joinBundle = await apiCache.getOrSet(`match:${matchId}:chat:wsjoin:c${match.currentCycle}`, 2000, async () => {
          const cycleFirstBall = await prisma.ball.findFirst({
            where: { matchId, matchCycle: match.currentCycle },
            orderBy: { seq: 'asc' },
            select: { timestamp: true },
          });

          const [recentChat, pinned, activeAnns] = await Promise.all([
            prisma.chatMessage.findMany({
              where: {
                matchId,
                moderationStatus: 'approved',
                isArchived: false,
                OR: [
                  { matchCycle: match.currentCycle },
                  ...(cycleFirstBall
                    ? [{ matchCycle: null, createdAt: { gte: cycleFirstBall.timestamp } }]
                    : []),
                ],
              },
              include: { reactions: true },
              orderBy: { createdAt: 'desc' },
              take: 50,
            }),
            prisma.chatMessage.findFirst({
              where: { matchId, isPinned: true },
              select: { id: true, userName: true, text: true },
            }),
            prisma.announcement.findMany({
              where: { status: 'sent', expiresAt: { gt: new Date() } },
              orderBy: { sentAt: 'desc' },
              take: 3,
            }),
          ]);

          const replyIds = recentChat.map((m) => m.replyToId).filter((x): x is string => Boolean(x));
          const replies = replyIds.length
            ? await prisma.chatMessage.findMany({
                where: { id: { in: replyIds } },
                select: { id: true, userName: true, text: true },
              })
            : [];
          const replyMap = new Map(replies.map((r) => [r.id, { userName: r.userName, text: r.text }]));

          return {
            messages: recentChat.reverse().map((m) => {
              const counts: Record<string, number> = {};
              for (const r of m.reactions) counts[r.emoji] = (counts[r.emoji] || 0) + 1;
              return {
                id: m.id,
                matchId: m.matchId,
                matchCycle: m.matchCycle,
                userId: m.userId,
                userName: m.userName,
                text: m.text,
                replyToId: m.replyToId,
                replyToPreview: m.replyToId ? replyMap.get(m.replyToId) || null : null,
                badge: m.badge,
                isSystem: m.isSystem,
                reactions: counts,
                createdAt: m.createdAt.toISOString(),
              };
            }),
            pinned,
            activeAnns: activeAnns.reverse().map((a) => ({
              id: a.id,
              title: a.title,
              message: a.message,
              level: a.type,
              expiresAt: a.expiresAt.toISOString(),
            })),
          };
        });

        const [maint, slowMode, flags] = await Promise.all([
          getSetting('maintenance'),
          getSetting('chat_slow_mode'),
          getSetting('feature_flags'),
        ]);

        if (ws.readyState === WebSocket.OPEN) {
          this.safeSend(
            ws,
            JSON.stringify({
              type: 'chat_history',
              matchId,
              messages: joinBundle.messages,
            })
          );

          if (joinBundle.pinned) {
            this.safeSend(ws, JSON.stringify({ type: 'chat_pinned', matchId, message: joinBundle.pinned }));
          }

          for (const a of joinBundle.activeAnns) {
            this.safeSend(ws, JSON.stringify({ type: 'announcement', ...a }));
          }

          this.safeSend(ws, JSON.stringify({ type: 'maintenance', enabled: maint.enabled, message: maint.message }));
          this.safeSend(ws, JSON.stringify({ type: 'slow_mode', matchId, seconds: slowMode.seconds }));
          this.safeSend(ws, JSON.stringify({ type: 'feature_flags', flags: flags as unknown as Record<string, boolean> }));
          this.safeSend(ws, JSON.stringify({ type: 'presence', matchId, onlineCount: this.getClientCount(matchId) }));
        }
      }

      while (client.buffer.length > 0) {
        const queued = client.buffer.shift()!;
        if (ws.readyState !== WebSocket.OPEN) break;
        if (queued.type === 'ball') {
          if (queued.seq <= client.lastSentSeq) continue;
          client.lastSentSeq = queued.seq;
        }
        this.safeSend(ws, JSON.stringify(queued));
      }

      client.state = 'live';

      if (ws.readyState === WebSocket.OPEN) {
        this.safeSend(
          ws,
          JSON.stringify({
            type: 'replay_complete',
            matchId,
            replayedCount: missedBalls.length,
            lastSeq: client.lastSentSeq,
          })
        );
      }
    } catch (err) {
      console.error('[ws] Error during client replay:', err);
      if (ws.readyState === WebSocket.OPEN) {
        this.safeSend(ws, JSON.stringify({ type: 'error', error: 'Failed to replay match stream' }));
      }
      ws.close(1011, 'Internal replay error');
    }
  }

  private updateTyping(matchId: string, clientId: string, isTyping: boolean): void {
    let map = this.typingByMatch.get(matchId);
    if (!map) {
      map = new Map();
      this.typingByMatch.set(matchId, map);
    }
    const now = Date.now();
    if (isTyping) {
      map.set(clientId, now + 3000);
    } else {
      map.delete(clientId);
    }
    for (const [cid, exp] of map.entries()) {
      if (exp < now) map.delete(cid);
    }
    this.broadcast(matchId, { type: 'typing', matchId, typingCount: map.size });
  }

  private broadcastPresence(matchId: string): void {
    const onlineCount = this.getClientCount(matchId);
    this.broadcast(matchId, { type: 'presence', matchId, onlineCount });
  }

  private formatBallMessage(ball: {
    seq: number;
    matchId: string;
    matchCycle: number;
    innings: number;
    over: number;
    ballInOver: number;
    legalBall: boolean;
    runs: number;
    batRuns: number;
    extraRuns: number;
    extraType: string | null;
    wicket: boolean;
    wicketType: string | null;
    batsman: string;
    nonStriker: string;
    bowler: string;
    battingTeam: string;
    bowlingTeam: string;
    commentary: string;
    totalRuns: number;
    totalWickets: number;
    oversCompleted: string;
    runRate: number;
    target: number | null;
    requiredRunRate: number | null;
    inningsEnded: boolean;
    matchEnded: boolean;
    winner: string | null;
    timestamp: Date;
  }): WsOutgoingMessage {
    return {
      type: 'ball',
      seq: ball.seq,
      matchId: ball.matchId,
      matchCycle: ball.matchCycle,
      innings: ball.innings,
      over: ball.over,
      ballInOver: ball.ballInOver,
      legalBall: ball.legalBall,
      runs: ball.runs,
      batRuns: ball.batRuns,
      extraRuns: ball.extraRuns,
      extraType: ball.extraType,
      wicket: ball.wicket,
      wicketType: ball.wicketType,
      batsman: ball.batsman,
      nonStriker: ball.nonStriker,
      bowler: ball.bowler,
      battingTeam: ball.battingTeam,
      bowlingTeam: ball.bowlingTeam,
      commentary: ball.commentary,
      totalRuns: ball.totalRuns,
      totalWickets: ball.totalWickets,
      oversCompleted: ball.oversCompleted,
      runRate: ball.runRate,
      target: ball.target,
      requiredRunRate: ball.requiredRunRate,
      inningsEnded: ball.inningsEnded,
      matchEnded: ball.matchEnded,
      winner: ball.winner,
      timestamp: ball.timestamp.toISOString(),
    };
  }

  broadcast(matchId: string, message: WsOutgoingMessage): { sent: number; droppedSlow: number; fanoutMs: number } {
    const room = this.clientsByMatch.get(matchId);
    if (!room || room.size === 0) return { sent: 0, droppedSlow: 0, fanoutMs: 0 };

    const t0 = Date.now();
    const serialized = JSON.stringify(message);
    let sent = 0;
    let droppedSlow = 0;

    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }

      // Backpressure guard: never let 1 stalled slow client block fan-out to healthy fans
      if (client.ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
        droppedSlow += 1;
        this.removeClient(client);
        try {
          client.ws.close(1013, 'Slow consumer');
        } catch {
          // ignore
        }
        continue;
      }

      if (client.state === 'replaying') {
        client.buffer.push(message);
      } else {
        if (message.type === 'ball') {
          if (message.seq <= client.lastSentSeq) continue;
          client.lastSentSeq = message.seq;
        }
        this.safeSend(client.ws, serialized);
        sent += 1;
      }
    }
    return { sent, droppedSlow, fanoutMs: Date.now() - t0 };
  }

  broadcastAll(message: WsOutgoingMessage): number {
    const serialized = JSON.stringify(message);
    let sent = 0;

    for (const room of this.clientsByMatch.values()) {
      for (const client of room) {
        if (client.ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          continue;
        }
        if (client.state === 'replaying') {
          client.buffer.push(message);
        } else {
          this.safeSend(client.ws, serialized);
        }
        sent += 1;
      }
    }
    return sent;
  }

  broadcastBall(matchId: string, ball: Parameters<MatchWsHub['formatBallMessage']>[0]): void {
    const stats = this.broadcast(matchId, this.formatBallMessage(ball));
    if (stats.fanoutMs >= 50 || stats.droppedSlow > 0) {
      console.log(
        JSON.stringify({
          event: 'ws_ball_fanout',
          matchId,
          seq: ball.seq,
          sent: stats.sent,
          droppedSlow: stats.droppedSlow,
          fanoutMs: stats.fanoutMs,
        })
      );
    }
  }

  getClientCount(matchId?: string): number {
    if (matchId) {
      return this.clientsByMatch.get(matchId)?.size || 0;
    }
    let total = 0;
    for (const room of this.clientsByMatch.values()) {
      total += room.size;
    }
    return total;
  }

  private runHeartbeat(): void {
    for (const room of this.clientsByMatch.values()) {
      for (const client of room) {
        if (!client.isAlive) {
          this.removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          this.removeClient(client);
        }
      }
    }
  }

  private safeSend(ws: WebSocket, payload: string): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(payload);
      } catch {
        // socket closing
      }
    }
  }

  private removeClient(client: ManagedClient): void {
    const room = this.clientsByMatch.get(client.matchId);
    if (room && room.delete(client)) {
      const tMap = this.typingByMatch.get(client.matchId);
      if (tMap) tMap.delete(client.id);
      if (room.size === 0) {
        this.clientsByMatch.delete(client.matchId);
      } else {
        this.broadcastPresence(client.matchId);
      }
    }
  }

  close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (!this.wss) return Promise.resolve();
    for (const room of this.clientsByMatch.values()) {
      for (const client of room) {
        client.ws.terminate();
      }
    }
    this.clientsByMatch.clear();
    this.typingByMatch.clear();
    return new Promise((resolve) => {
      this.wss!.close(() => {
        this.wss = null;
        resolve();
      });
    });
  }
}

export const wsHub = new MatchWsHub();
