import { WebSocketServer, WebSocket } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { prisma } from '../db/prisma.js';

export type WsOutgoingMessage =
  | ({ type: 'ball'; seq: number } & Record<string, unknown>)
  | { type: 'commentary_update'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; id: string; matchId: string; userId: string; userName: string; text: string; createdAt: string }
  | { type: 'chat_history'; matchId: string; messages: Array<{ id: string; matchId: string; userId: string; userName: string; text: string; createdAt: string }> }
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
  | { type: 'replay_complete'; matchId: string; replayedCount: number; lastSeq: number }
  | { type: 'error'; error: string }
  | { type: 'pong'; ts: number };

interface ManagedClient {
  ws: WebSocket;
  matchId: string;
  state: 'replaying' | 'live';
  buffer: WsOutgoingMessage[];
  lastSentSeq: number;
  isAlive: boolean;
}

class MatchWsHub {
  private wss: WebSocketServer | null = null;
  private clientsByMatch = new Map<string, Set<ManagedClient>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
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

    // Register immediately in "replaying" state BEFORE any async DB query
    // so live balls bowled during replay are buffered, never lost or interleaved.
    const client: ManagedClient = {
      ws,
      matchId,
      state: 'replaying',
      buffer: [],
      lastSentSeq: since,
      isAlive: true,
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
        if (msg && msg.type === 'ping') {
          this.safeSend(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed non-JSON client frames
      }
    });

    ws.on('close', () => {
      this.removeClient(client);
    });

    ws.on('error', () => {
      this.removeClient(client);
    });

    try {
      const match = await prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true },
      });

      if (!match) {
        this.safeSend(ws, JSON.stringify({ type: 'error', error: `Match '${matchId}' not found` }));
        ws.close(1008, 'Match not found');
        return;
      }

      // Replay missed balls with seq > since in ascending order
      const missedBalls = await prisma.ball.findMany({
        where: {
          matchId,
          seq: { gt: since },
        },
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

      // Also send last 50 chat messages on join (for Phase 5 chat hydration)
      const recentChat = await prisma.chatMessage.findMany({
        where: { matchId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });

      if (ws.readyState === WebSocket.OPEN) {
        this.safeSend(
          ws,
          JSON.stringify({
            type: 'chat_history',
            matchId,
            messages: recentChat.reverse().map((m) => ({
              id: m.id,
              matchId: m.matchId,
              userId: m.userId,
              userName: m.userName,
              text: m.text,
              createdAt: m.createdAt.toISOString(),
            })),
          })
        );
      }

      // Flush buffered live messages, dropping any ball already replayed (seq <= lastSentSeq)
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

  /**
   * Broadcasts a message to all connected clients of a match.
   * Pre-serializes JSON ONCE (no per-client DB queries or repeated JSON.stringify).
   */
  broadcast(matchId: string, message: WsOutgoingMessage): void {
    const room = this.clientsByMatch.get(matchId);
    if (!room || room.size === 0) return;

    const serialized = JSON.stringify(message);

    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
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
      }
    }
  }

  broadcastBall(matchId: string, ball: Parameters<MatchWsHub['formatBallMessage']>[0]): void {
    this.broadcast(matchId, this.formatBallMessage(ball));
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
        // Socket closing concurrently
      }
    }
  }

  private removeClient(client: ManagedClient): void {
    const room = this.clientsByMatch.get(client.matchId);
    if (room) {
      room.delete(client);
      if (room.size === 0) {
        this.clientsByMatch.delete(client.matchId);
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
    return new Promise((resolve) => {
      this.wss!.close(() => {
        this.wss = null;
        resolve();
      });
    });
  }
}

export const wsHub = new MatchWsHub();
