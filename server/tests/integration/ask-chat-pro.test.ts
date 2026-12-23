import http from 'node:http';
import request from 'supertest';
import WebSocket from 'ws';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData } from '../../src/db/seed.js';
import { wsHub } from '../../src/services/wsHub.js';
import { matchSimulator } from '../../src/services/simulator.js';
import { chatRateLimiter } from '../../src/services/moderation.js';
import { resetAskRateLimits } from '../../src/routes/ask.js';
import { setSetting } from '../../src/services/settings.js';

const app = createApp();
let server: http.Server;
let port = 0;

let fanAToken = '';
let fanAId = '';
let fanBToken = '';
let adminToken = '';

function openWs(): Promise<{ ws: WebSocket; msgs: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const msgs: Array<Record<string, unknown>> = [];
    ws.on('message', (d) => {
      try {
        msgs.push(JSON.parse(d.toString()));
      } catch {
        // ignore
      }
    });
    ws.on('open', () => resolve({ ws, msgs }));
    ws.on('error', reject);
  });
}

async function waitFor(fn: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('waitFor timed out');
}

describe('Ask the Match Pro & Live Fan Chat Pro', () => {
  beforeAll(async () => {
    await ensureSeedData();
    resetAskRateLimits();
    chatRateLimiter.reset();
    await setSetting('maintenance', { enabled: false, message: '' });
    await setSetting('chat_slow_mode', { seconds: 0 });
    await setSetting('feature_flags', {
      voiceAsk: true,
      pwaBanner: true,
      inningsSummary: true,
      announcements: true,
      chat: true,
      predictions: true,
    });

    server = http.createServer(app);
    wsHub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;

    // Bowl a small controlled sample so Ask questions have deterministic facts including a wicket
    for (const outcome of [
      { kind: '4' as const, legalBall: true, runs: 4, batRuns: 4, extraRuns: 0, extraType: null, wicket: false, wicketType: null },
      { kind: '6' as const, legalBall: true, runs: 6, batRuns: 6, extraRuns: 0, extraType: null, wicket: false, wicketType: null },
      { kind: '1' as const, legalBall: true, runs: 1, batRuns: 1, extraRuns: 0, extraType: null, wicket: false, wicketType: null },
      { kind: 'wicket' as const, legalBall: true, runs: 0, batRuns: 0, extraRuns: 0, extraType: null, wicket: true, wicketType: 'bowled' },
    ]) {
      await matchSimulator.bowlNextBall('demo', outcome);
    }

    const rA = await request(app)
      .post('/api/auth/signup')
      .send({ email: `pro-a-${Date.now()}@test.local`, password: 'Password123!', name: 'ProFanA' });
    fanAToken = rA.body.token;
    fanAId = rA.body.user.id;

    const rB = await request(app)
      .post('/api/auth/signup')
      .send({ email: `pro-b-${Date.now()}@test.local`, password: 'Password123!', name: 'ProFanB' });
    fanBToken = rB.body.token;

    const rAdmin = await request(app)
      .post('/api/auth/login')
      .send({ email: process.env.ADMIN_EMAIL || 'admin@krikbuzz.live', password: process.env.ADMIN_PASSWORD || 'AdminPassword123!' });
    adminToken = rAdmin.body.token;
  });

  afterAll(async () => {
    await setSetting('chat_slow_mode', { seconds: 0 });
    resetAskRateLimits();
    chatRateLimiter.reset();
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  });

  it('Ask Pro returns answer cards, scope, followUps, Hinglish phrasing, suggestions & refuses unanswerable', async () => {
    const sug = await request(app).get('/api/matches/demo/ask/suggestions');
    expect(sug.status).toBe(200);
    expect(Array.isArray(sug.body.suggestions)).toBe(true);
    expect(sug.body.suggestions.length).toBeGreaterThan(0);

    const topRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanAToken}`)
      .send({ question: 'Who is top scorer?', language: 'english' });
    expect(topRes.status).toBe(200);
    expect(topRes.body.refused).toBe(false);
    expect(topRes.body.scope).toContain('Live demo match');
    expect(topRes.body.card).toBeTruthy();
    expect(Array.isArray(topRes.body.followUps)).toBe(true);

    const hiRes = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'Top scorer kaun hai?', language: 'hinglish' });
    expect(hiRes.status).toBe(200);
    expect(hiRes.body.refused).toBe(false);
    expect(hiRes.body.language).toBe('hinglish');

    const overRes = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What happened in over 1?' });
    expect(overRes.status).toBe(200);
    expect(overRes.body.answer.toLowerCase()).toContain('over 1');

    const unans = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is Rohit Sharma net worth?' });
    expect(unans.status).toBe(200);
    expect(unans.body.refused).toBe(true);

    // History & Feedback
    const hist = await request(app)
      .get('/api/matches/demo/ask/history')
      .set('Authorization', `Bearer ${fanAToken}`);
    expect(hist.status).toBe(200);
    expect(hist.body.history.length).toBeGreaterThanOrEqual(1);

    const fb = await request(app)
      .post('/api/matches/demo/ask/feedback')
      .send({ question: 'Who is top scorer?', answer: topRes.body.answer, rating: 'up' });
    expect(fb.status).toBe(201);

    const clr = await request(app)
      .delete('/api/matches/demo/ask/history')
      .set('Authorization', `Bearer ${fanAToken}`);
    expect(clr.status).toBe(200);
  });

  it('Ask endpoint enforces 20/minute rate limit with 429', async () => {
    resetAskRateLimits();
    const rateTokenRes = await request(app)
      .post('/api/auth/signup')
      .send({ email: `ask-rl-${Date.now()}@test.local`, password: 'Password123!', name: 'AskRL' });
    const token = rateTokenRes.body.token;

    let got429 = false;
    for (let i = 0; i < 22; i++) {
      const r = await request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${token}`)
        .send({ question: 'Current run rate?' });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    expect(got429).toBe(true);
    resetAskRateLimits();
  });

  it('Chat Pro supports reactions toggle, reply previews, XSS-safe storage, reports & online presence count', async () => {
    const c1 = await openWs();
    const c2 = await openWs();
    const c3 = await openWs();

    try {
      await waitFor(() => c1.msgs.some((m) => m.type === 'presence' && Number(m.onlineCount) >= 3));

      // Typing must NOT persist to DB
      const beforeChatCount = await prisma.chatMessage.count({ where: { matchId: 'demo' } });
      c1.ws.send(JSON.stringify({ type: 'typing', isTyping: true }));
      await waitFor(() => c2.msgs.some((m) => m.type === 'typing' && Number(m.typingCount) >= 1));
      const afterTypingCount = await prisma.chatMessage.count({ where: { matchId: 'demo' } });
      expect(afterTypingCount).toBe(beforeChatCount);

      // Base message (including XSS-like payload stored verbatim as text — React escapes on render)
      const xssText = 'Nice six! <script>alert(1)</script>';
      const m1 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanAToken}`)
        .send({ text: xssText });
      expect(m1.status).toBe(201);
      expect(m1.body.text).toBe(xssText);
      expect(m1.body.userId).toBe(fanAId);

      // Reply to m1
      const m2 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanBToken}`)
        .send({ text: 'Totally agree @ProFanA!', replyToId: m1.body.id });
      expect(m2.status).toBe(201);
      expect(m2.body.replyToPreview?.userName).toBe('ProFanA');

      // Reaction add + broadcast to c2
      const rx1 = await request(app)
        .post(`/api/matches/demo/chat/${m1.body.id}/react`)
        .set('Authorization', `Bearer ${fanBToken}`)
        .send({ emoji: '🔥' });
      expect(rx1.status).toBe(200);
      expect(rx1.body.action).toBe('added');
      expect(rx1.body.counts['🔥']).toBe(1);
      await waitFor(() =>
        c2.msgs.some((m) => m.type === 'chat_reaction' && m.messageId === m1.body.id && (m.counts as Record<string, number>)?.['🔥'] === 1)
      );

      // Reaction toggle off
      const rx2 = await request(app)
        .post(`/api/matches/demo/chat/${m1.body.id}/react`)
        .set('Authorization', `Bearer ${fanBToken}`)
        .send({ emoji: '🔥' });
      expect(rx2.status).toBe(200);
      expect(rx2.body.action).toBe('removed');
      expect(rx2.body.counts['🔥'] || 0).toBe(0);

      // Report message
      const rep = await request(app)
        .post(`/api/matches/demo/chat/${m1.body.id}/report`)
        .set('Authorization', `Bearer ${fanBToken}`)
        .send({ reason: 'Test report' });
      expect(rep.status).toBe(201);
      expect(rep.body.ok).toBe(true);

      // Pagination check
      const page = await request(app).get('/api/matches/demo/chat?limit=2');
      expect(page.status).toBe(200);
      expect(page.body.messages.length).toBeLessThanOrEqual(2);
    } finally {
      c1.ws.close();
      c2.ws.close();
      c3.ws.close();
    }
  });

  it('System message on wicket appears in chat and does not consume user rate limit', async () => {
    const sysBefore = await prisma.chatMessage.count({ where: { matchId: 'demo', isSystem: true } });
    expect(sysBefore).toBeGreaterThanOrEqual(1);

    // A fan can still send 5 normal messages immediately
    chatRateLimiter.reset();
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanAToken}`)
        .send({ text: `Cheer ${i + 1}!` });
      expect(r.status).toBe(201);
    }
  });

  it('Polls support one-vote-per-user upsert, live WS updates, and reject abusive poll text with 422', async () => {
    const abusive = await request(app)
      .post('/api/matches/demo/polls')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ question: 'You are an idiot bastard?', options: ['Yes', 'No'] });
    expect(abusive.status).toBe(422);

    const created = await request(app)
      .post('/api/matches/demo/polls')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ question: 'Who wins this match?', options: ['Mumbai Mavericks', 'Bengaluru Titans'], durationMinutes: 10 });
    expect(created.status).toBe(201);
    const pollId = created.body.id;

    // Fan A votes option 0
    const v1 = await request(app)
      .post(`/api/matches/demo/polls/${pollId}/vote`)
      .set('Authorization', `Bearer ${fanAToken}`)
      .send({ optionIndex: 0 });
    expect(v1.status).toBe(200);
    expect(v1.body.totalVotes).toBe(1);
    expect(v1.body.counts[0]).toBe(1);

    // Fan A switches vote to option 1 -> totalVotes MUST stay 1 (upsert)
    const v2 = await request(app)
      .post(`/api/matches/demo/polls/${pollId}/vote`)
      .set('Authorization', `Bearer ${fanAToken}`)
      .send({ optionIndex: 1 });
    expect(v2.status).toBe(200);
    expect(v2.body.totalVotes).toBe(1);
    expect(v2.body.counts[0]).toBe(0);
    expect(v2.body.counts[1]).toBe(1);
  });

  it('Slow mode is enforced server-side for fans', async () => {
    chatRateLimiter.reset();
    await setSetting('chat_slow_mode', { seconds: 10 });
    try {
      const r1 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanBToken}`)
        .send({ text: 'First slow mode msg' });
      expect(r1.status).toBe(201);

      const r2 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanBToken}`)
        .send({ text: 'Second slow mode msg' });
      expect(r2.status).toBe(429);
      expect(r2.body.code).toBe('SLOW_MODE');
    } finally {
      await setSetting('chat_slow_mode', { seconds: 0 });
    }
  });
});
