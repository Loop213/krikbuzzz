import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData } from '../../src/db/seed.js';
import { env } from '../../src/config/env.js';
import { matchSimulator } from '../../src/services/simulator.js';
import { chatRateLimiter } from '../../src/services/moderation.js';
import { scoreCompletedOver } from '../../src/services/predictions.js';

const app = createApp();

let fanToken = '';
let fan2Token = '';
let adminToken = '';
let fanUserId = '';
let fan2UserId = '';

describe('API contract integration tests', () => {
  beforeAll(async () => {
    await ensureSeedData();
    // Clean transient rows from any previous test run on the test DB
    await prisma.prediction.deleteMany({ where: { matchId: 'demo' } });
    await prisma.chatMessage.deleteMany({ where: { matchId: 'demo' } });
    await prisma.inningsSummary.deleteMany({ where: { matchId: 'demo' } });
    await prisma.ball.deleteMany({ where: { matchId: 'demo' } });
    await prisma.match.update({
      where: { id: 'demo' },
      data: { currentCycle: 1, currentInnings: 1, lastSeq: 0, target: null, winner: null, status: 'live' },
    });
    await prisma.user.deleteMany({
      where: { email: { in: ['fan1@test.com', 'fan2@test.com', 'hacker@test.com'] } },
    });
    chatRateLimiter.reset();
  });

  afterAll(async () => {
    matchSimulator.stopAll();
    await prisma.$disconnect();
  });

  it('GET /api/health returns { status: "ok" }', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('POST /api/auth/signup always assigns role "fan" even if body passes role "admin"', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: 'fan1@test.com',
      password: 'Password123!',
      name: 'Fan One',
      role: 'admin',
    });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe('fan1@test.com');
    expect(res.body.user.role).toBe('fan');
    fanToken = res.body.token;
    fanUserId = res.body.user.id;

    // Duplicate email -> 409
    const dup = await request(app).post('/api/auth/signup').send({
      email: 'fan1@test.com',
      password: 'Password123!',
      name: 'Fan One Again',
    });
    expect(dup.status).toBe(409);

    // Second fan for leaderboard test
    const res2 = await request(app).post('/api/auth/signup').send({
      email: 'fan2@test.com',
      password: 'Password123!',
      name: 'Fan Two',
    });
    expect(res2.status).toBe(201);
    fan2Token = res2.body.token;
    fan2UserId = res2.body.user.id;
  });

  it('POST /api/auth/login validates credentials and returns 401 on wrong password', async () => {
    const bad = await request(app).post('/api/auth/login').send({
      email: 'fan1@test.com',
      password: 'WrongPassword',
    });
    expect(bad.status).toBe(401);

    const good = await request(app).post('/api/auth/login').send({
      email: env.adminEmail,
      password: env.adminPassword,
    });
    expect(good.status).toBe(200);
    expect(['admin', 'super_admin']).toContain(good.body.user.role);
    adminToken = good.body.token;
  });

  it('POST /api/matches/demo/simulate enforces auth & admin role strictly', async () => {
    const noAuth = await request(app).post('/api/matches/demo/simulate').send({ action: 'step' });
    expect(noAuth.status).toBe(401);

    const fanAuth = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'step' });
    expect(fanAuth.status).toBe(403);

    const adminAuth = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(adminAuth.status).toBe(200);
    expect(adminAuth.body.ball.seq).toBe(1);
    expect(adminAuth.body.ball.commentary.length).toBeGreaterThan(5);
  });

  it('GET /api/matches includes demo match and balls?since= works accurately', async () => {
    const matchesRes = await request(app).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    expect(Array.isArray(matchesRes.body)).toBe(true);
    expect(matchesRes.body.some((m: { id: string }) => m.id === 'demo')).toBe(true);

    const invalidRes = await request(app).get('/api/matches/nonexistent-match/balls?since=0');
    expect(invalidRes.status).toBe(404);

    // Bowl 2 more balls so we have seq 1, 2, 3
    await matchSimulator.bowlNextBall('demo');
    await matchSimulator.bowlNextBall('demo');

    const allRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(allRes.status).toBe(200);
    expect(allRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3]);

    const sinceRes = await request(app).get('/api/matches/demo/balls?since=1');
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3]);
  });

  it('validates predictions: invalid bucket 400, locked over 422, duplicate 409, idempotent scoring & leaderboard', async () => {
    // No auth -> 401
    const unauth = await request(app).post('/api/matches/demo/predictions').send({
      innings: 1,
      over: 2,
      bucket: '6-10',
    });
    expect(unauth.status).toBe(401);

    // Invalid bucket -> 400
    const invalidBucket = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 2, bucket: '99+' });
    expect(invalidBucket.status).toBe(400);

    // Over 1 has already started -> locked (422)
    // Make sure at least 1 legal ball in over 1 exists
    const legalCount = await prisma.ball.count({
      where: { matchId: 'demo', matchCycle: 1, innings: 1, over: 1, legalBall: true },
    });
    if (legalCount === 0) {
      await matchSimulator.bowlNextBall('demo', {
        kind: '1',
        legalBall: true,
        runs: 1,
        batRuns: 1,
        extraRuns: 0,
        extraType: null,
        wicket: false,
        wicketType: null,
      });
    }

    const late = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(late.status).toBe(422);

    // Predict over 2 (open!)
    const ok1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(ok1.status).toBe(201);

    // Duplicate prediction -> 409
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 2, bucket: '11+' });
    expect(dup.status).toBe(409);

    // Fan 2 predicts 0-5 for over 2
    const ok2 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 2, bucket: '0-5' });
    expect(ok2.status).toBe(201);

    // Complete over 1, then bowl exactly 8 runs in over 2 (6-10 -> 10 pts for fan1, 3 pts for fan2)
    while (true) {
      const legalInOver1 = await prisma.ball.count({
        where: { matchId: 'demo', matchCycle: 1, innings: 1, over: 1, legalBall: true },
      });
      if (legalInOver1 >= 6) break;
      await matchSimulator.bowlNextBall('demo', {
        kind: 'dot',
        legalBall: true,
        runs: 0,
        batRuns: 0,
        extraRuns: 0,
        extraType: null,
        wicket: false,
        wicketType: null,
      });
    }

    // Bowl over 2: four (4) + four (4) + 4 dots = 8 runs total
    const over2Outcomes = [4, 4, 0, 0, 0, 0];
    for (const r of over2Outcomes) {
      await matchSimulator.bowlNextBall('demo', {
        kind: r === 4 ? '4' : 'dot',
        legalBall: true,
        runs: r,
        batRuns: r,
        extraRuns: 0,
        extraType: null,
        wicket: false,
        wicketType: null,
      });
    }

    // Wait briefly for async scoring triggered by simulator
    await new Promise((r) => setTimeout(r, 150));

    // Re-running scoreCompletedOver MUST be idempotent (scoredCount = 0)
    const rerun = await scoreCompletedOver({ matchId: 'demo', matchCycle: 1, innings: 1, over: 2 });
    expect(rerun.scoredCount).toBe(0);

    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.length).toBe(2);
    expect(lbRes.body[0].userId).toBe(fanUserId);
    expect(lbRes.body[0].points).toBe(10);
    expect(lbRes.body[1].userId).toBe(fan2UserId);
    expect(lbRes.body[1].points).toBe(3);
  });

  it('moderates chat (422 abusive, not stored) and enforces 5 msgs / 10s rate limit (429)', async () => {
    chatRateLimiter.reset(fanUserId);

    const abuse = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'you are a fucking idiot' });
    expect(abuse.status).toBe(422);

    const historyAfterAbuse = await request(app).get('/api/matches/demo/chat');
    expect(historyAfterAbuse.body.messages.some((m: { text: string }) => m.text.includes('idiot'))).toBe(false);

    // Send 4 more allowed messages (note: abusive check already consumed 1 slot in sliding window!)
    chatRateLimiter.reset(fanUserId);
    for (let i = 1; i <= 5; i++) {
      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: `Go team! Cheer #${i}` });
      expect(ok.status).toBe(201);
    }

    const sixth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'This should hit rate limit!' });
    expect(sixth.status).toBe(429);
  });

  it('POST /api/matches/demo/ask grounds top scorer in DB and refuses unanswerable questions', async () => {
    // Compute true top scorer directly from DB
    const balls = await prisma.ball.findMany({ where: { matchId: 'demo', matchCycle: 1, innings: 1 } });
    const runsByBatter = new Map<string, number>();
    for (const b of balls) {
      runsByBatter.set(b.batsman, (runsByBatter.get(b.batsman) || 0) + b.batRuns);
    }
    const [topName, topRuns] = Array.from(runsByBatter.entries()).sort((a, b) => b[1] - a[1])[0];

    const askTop = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'Who is the top scorer right now?' });
    expect(askTop.status).toBe(200);
    expect(askTop.body.answer).toContain(topName);
    expect(askTop.body.answer).toContain(String(topRuns));

    const askAge = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is Rohit Sharma age and salary?' });
    expect(askAge.status).toBe(200);
    expect(askAge.body.answer.toLowerCase()).toMatch(/don't have|cannot|only answer/);
  });

  it('keeps commentary present for every ball and never resets seq across match cycles', async () => {
    // Force balls to verify commentary exists on every ball
    const allBalls = await prisma.ball.findMany({ where: { matchId: 'demo' } });
    for (const b of allBalls) {
      expect(b.commentary && b.commentary.length > 0).toBe(true);
    }

    // Set last ball as matchEnded=true to verify next ball starts cycle 2 WITHOUT resetting seq
    const last = allBalls[allBalls.length - 1];
    await prisma.ball.update({
      where: { id: last.id },
      data: { innings: 2, inningsEnded: true, matchEnded: true, winner: 'Mumbai Mavericks' },
    });
    await prisma.match.update({
      where: { id: 'demo' },
      data: { currentInnings: 2 },
    });

    const nextCycleBall = await matchSimulator.bowlNextBall('demo');
    expect(nextCycleBall.matchCycle).toBe(2);
    expect(nextCycleBall.innings).toBe(1);
    expect(nextCycleBall.seq).toBe(last.seq + 1); // seq NEVER resets!
  });
});
