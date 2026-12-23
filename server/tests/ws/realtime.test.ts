import http from 'node:http';
import WebSocket from 'ws';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData } from '../../src/db/seed.js';
import { wsHub } from '../../src/services/wsHub.js';
import { matchSimulator } from '../../src/services/simulator.js';
import { chatRateLimiter } from '../../src/services/moderation.js';

let server: http.Server;
let port = 0;
let wsBase = '';
let httpBase = '';
let fanToken = '';

function openClient(path: string): Promise<{ ws: WebSocket; messages: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}${path}`);
    const messages: Array<Record<string, unknown>> = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        // ignore
      }
    });
    ws.on('open', () => resolve({ ws, messages }));
    ws.on('error', reject);
  });
}

function waitForEvent(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 2000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', handler);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS event`));
    }, timeoutMs);

    const handler = (data: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(data.toString());
        if (predicate(msg)) {
          clearTimeout(timer);
          ws.off('message', handler);
          resolve(msg);
        }
      } catch {
        // ignore
      }
    };

    ws.on('message', handler);
  });
}

describe('WebSocket realtime, 50-client fan-out & reconnect replay tests', () => {
  beforeAll(async () => {
    await ensureSeedData();
    await prisma.ball.deleteMany({ where: { matchId: 'demo' } });
    await prisma.chatMessage.deleteMany({ where: { matchId: 'demo' } });
    await prisma.match.update({
      where: { id: 'demo' },
      data: { currentCycle: 1, currentInnings: 1, lastSeq: 0, target: null, winner: null, status: 'live' },
    });

    const app = createApp();
    server = http.createServer(app);
    wsHub.attach(server);

    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        wsBase = `ws://127.0.0.1:${port}`;
        httpBase = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    // Ensure a test fan account
    await prisma.user.deleteMany({ where: { email: 'wsfan@test.com' } });
    const signupRes = await request(httpBase).post('/api/auth/signup').send({
      email: 'wsfan@test.com',
      password: 'Password123!',
      name: 'WS Fan',
    });
    fanToken = signupRes.body.token;
    chatRateLimiter.reset();
  });

  afterAll(async () => {
    matchSimulator.stopAll();
    await wsHub.close();
    server.close();
    await prisma.$disconnect();
  });

  it('delivers every live ball to 50 simultaneous WebSocket clients within 1 second', async () => {
    // Seed 2 balls first
    await matchSimulator.bowlNextBall('demo');
    await matchSimulator.bowlNextBall('demo');

    // Connect 50 clients simultaneously
    const clients = await Promise.all(
      Array.from({ length: 50 }, () => openClient('/ws?matchId=demo&since=2'))
    );
    expect(clients.length).toBe(50);

    // Wait for all clients to finish replay
    await Promise.all(
      clients.map((c) => {
        if (c.messages.some((m) => m.type === 'replay_complete')) return Promise.resolve();
        return waitForEvent(c.ws, (m) => m.type === 'replay_complete');
      })
    );

    const startTime = Date.now();
    const waitAll = Promise.all(
      clients.map((c) => waitForEvent(c.ws, (m) => m.type === 'ball' && m.seq === 3, 1000))
    );

    const bowled = await matchSimulator.bowlNextBall('demo');
    expect(bowled.seq).toBe(3);

    const received = await waitAll;
    const elapsed = Date.now() - startTime;

    expect(received.length).toBe(50);
    expect(elapsed).toBeLessThan(1000);
    for (const msg of received) {
      expect(msg.seq).toBe(3);
    }

    // Close all 50
    await Promise.all(
      clients.map(
        (c) =>
          new Promise<void>((resolve) => {
            c.ws.once('close', () => resolve());
            c.ws.close();
          })
      )
    );
  });

  it('replays exactly the 5 missed balls in order on reconnect BEFORE any live ball with zero duplicates', async () => {
    // Client disconnects after seeing seq 3
    const lastSeenSeq = 3;

    // Bowl exactly 5 balls while disconnected (seq 4, 5, 6, 7, 8)
    for (let i = 0; i < 5; i++) {
      await matchSimulator.bowlNextBall('demo');
    }

    // Reconnect with since=3
    const client = await openClient(`/ws?matchId=demo&since=${lastSeenSeq}`);
    await waitForEvent(client.ws, (m) => m.type === 'replay_complete', 2000);

    // Now bowl live ball seq 9
    const livePromise = waitForEvent(client.ws, (m) => m.type === 'ball' && m.seq === 9, 1000);
    await matchSimulator.bowlNextBall('demo');
    await livePromise;

    const ballSeqs = client.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    expect(ballSeqs).toEqual([4, 5, 6, 7, 8, 9]);

    client.ws.close();
  });

  it('broadcasts normal chat over WS and does NOT broadcast blocked abusive chat', async () => {
    const listener = await openClient('/ws?matchId=demo&since=9');
    await waitForEvent(listener.ws, (m) => m.type === 'replay_complete', 2000);

    const abusivePromise = request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'shut up you asshole' });
    const abusiveRes = await abusivePromise;
    expect(abusiveRes.status).toBe(422);

    const chatPromise = waitForEvent(listener.ws, (m) => m.type === 'chat', 1000);
    const normalRes = await request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'What a brilliant cover drive!' });
    expect(normalRes.status).toBe(201);

    const wsMsg = await chatPromise;
    expect(wsMsg.text).toBe('What a brilliant cover drive!');
    expect(wsMsg.userName).toBe('WS Fan');

    // Confirm abusive message never appeared on WS
    const allChatTexts = listener.messages
      .filter((m) => m.type === 'chat')
      .map((m) => String(m.text));
    expect(allChatTexts).toEqual(['What a brilliant cover drive!']);

    listener.ws.close();
  });
});
