import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData, DEMO_TEAM_A, DEMO_TEAM_B } from '../../src/db/seed.js';
import { apiCache, invalidateChatCache } from '../../src/services/cache.js';

const app = createApp();
const MATCH_ID = 'cycle_cache_test';

describe('Single-flight Cache, Chat Cycle Isolation & Scoreboard Performance', () => {
  let adminId = '';
  let fanToken = '';

  beforeAll(async () => {
    await ensureSeedData();
    apiCache.clear();

    const admin = await prisma.user.findFirst({ where: { role: 'super_admin' } });
    adminId = admin!.id;

    const fanRes = await request(app)
      .post('/api/auth/signup')
      .send({ email: `cc-fan-${Date.now()}@test.local`, password: 'Password123!', name: 'CycleFan' });
    fanToken = fanRes.body.token;

    await prisma.chatMessage.deleteMany({ where: { matchId: MATCH_ID } });
    await prisma.ball.deleteMany({ where: { matchId: MATCH_ID } });
    await prisma.match.deleteMany({ where: { id: MATCH_ID } });

    await prisma.match.create({
      data: {
        id: MATCH_ID,
        title: 'Cycle Test Match',
        teamA: DEMO_TEAM_A.name,
        teamB: DEMO_TEAM_B.name,
        teamAShort: DEMO_TEAM_A.short,
        teamBShort: DEMO_TEAM_B.short,
        teamAPlayers: JSON.stringify(DEMO_TEAM_A.players),
        teamBPlayers: JSON.stringify(DEMO_TEAM_B.players),
        oversLimit: 20,
        status: 'live',
        currentCycle: 2,
        currentInnings: 1,
        lastSeq: 1,
      },
    });

    await prisma.chatMessage.create({
      data: {
        matchId: MATCH_ID,
        matchCycle: 1,
        userId: adminId,
        userName: 'Match Centre',
        text: 'OLD_CYCLE_1_RESULT',
        isSystem: true,
        moderationStatus: 'approved',
      },
    });
    await prisma.chatMessage.create({
      data: {
        matchId: MATCH_ID,
        matchCycle: 2,
        userId: adminId,
        userName: 'Match Centre',
        text: 'CURRENT_CYCLE_2_EVENT',
        isSystem: true,
        moderationStatus: 'approved',
      },
    });
  });

  afterAll(async () => {
    apiCache.clear();
    await prisma.chatMessage.deleteMany({ where: { matchId: MATCH_ID } });
    await prisma.ball.deleteMany({ where: { matchId: MATCH_ID } });
    await prisma.match.deleteMany({ where: { id: MATCH_ID } });
    await prisma.$disconnect();
  });

  it('coalesces 100 concurrent cold cache lookups into exactly 1 loader call', async () => {
    let dbCalls = 0;
    const key = 'test:singleflight:100';
    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        apiCache.getOrSet(key, 2000, async () => {
          dbCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return { score: '142/3' };
        })
      )
    );
    expect(dbCalls).toBe(1);
    expect(results.every((r) => r.score === '142/3')).toBe(true);
  });

  it('serves 100 concurrent scoreboard HTTP requests swiftly with zero errors', async () => {
    apiCache.clear();
    const t0 = Date.now();
    const resps = await Promise.all(
      Array.from({ length: 100 }, () => request(app).get(`/api/matches/${MATCH_ID}/scoreboard`))
    );
    const totalMs = Date.now() - t0;
    expect(resps.every((r) => r.status === 200)).toBe(true);
    expect(totalMs).toBeLessThan(3000);
  });

  it('isolates fan chat to the current match cycle by default', async () => {
    invalidateChatCache(MATCH_ID);
    const current = await request(app).get(`/api/matches/${MATCH_ID}/chat`);
    expect(current.status).toBe(200);
    const texts = current.body.messages.map((m: { text: string }) => m.text);
    expect(texts).toContain('CURRENT_CYCLE_2_EVENT');
    expect(texts).not.toContain('OLD_CYCLE_1_RESULT');

    const all = await request(app).get(`/api/matches/${MATCH_ID}/chat?includeOldCycles=true`);
    expect(all.status).toBe(200);
    const allTexts = all.body.messages.map((m: { text: string }) => m.text);
    expect(allTexts).toContain('OLD_CYCLE_1_RESULT');
    expect(allTexts).toContain('CURRENT_CYCLE_2_EVENT');

    // New fan message is stamped with currentCycle (2)
    const sent = await request(app)
      .post(`/api/matches/${MATCH_ID}/chat`)
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Kya mast match hai bhai!' });
    expect(sent.status).toBe(201);
    expect(sent.body.matchCycle).toBe(2);
  });
});
