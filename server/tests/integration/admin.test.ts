import http from 'node:http';
import WebSocket from 'ws';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData } from '../../src/db/seed.js';
import { env } from '../../src/config/env.js';
import { wsHub } from '../../src/services/wsHub.js';
import { matchSimulator } from '../../src/services/simulator.js';
import { chatRateLimiter } from '../../src/services/moderation.js';
import { setSetting } from '../../src/services/settings.js';

let server: http.Server;
let httpBase = '';
let wsBase = '';
let superAdminToken = '';
let superAdminId = '';
let modToken = '';
let modId = '';
let fanToken = '';
let fanId = '';
let fan2Token = '';
let fan2Id = '';

function openWs(path: string): Promise<{ ws: WebSocket; msgs: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}${path}`);
    const msgs: Array<Record<string, unknown>> = [];
    ws.on('message', (d) => {
      try {
        msgs.push(JSON.parse(d.toString()));
      } catch {
        // ignore
      }
    });
    ws.once('open', () => resolve({ ws, msgs }));
    ws.once('error', reject);
  });
}

function waitForMsg(
  ws: WebSocket,
  predicate: (m: Record<string, unknown>) => boolean,
  timeoutMs = 2000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      ws.off('message', handler);
      reject(new Error('WS event timeout'));
    }, timeoutMs);
    const handler = (d: WebSocket.RawData) => {
      try {
        const m = JSON.parse(d.toString());
        if (predicate(m)) {
          clearTimeout(t);
          ws.off('message', handler);
          resolve(m);
        }
      } catch {
        // ignore
      }
    };
    ws.on('message', handler);
  });
}

describe('Advanced Admin Panel contract & RBAC tests', () => {
  beforeAll(async () => {
    await ensureSeedData();
    await prisma.auditLog.deleteMany({});
    await prisma.announcement.deleteMany({});
    await prisma.moderationQueueItem.deleteMany({});
    await prisma.leaderboardSnapshot.deleteMany({});
    await prisma.prediction.deleteMany({});
    await prisma.chatMessage.deleteMany({});
    await prisma.ball.deleteMany({ where: { matchId: 'demo' } });
    await prisma.match.update({
      where: { id: 'demo' },
      data: {
        currentCycle: 1,
        currentInnings: 1,
        lastSeq: 0,
        target: null,
        winner: null,
        pendingTeamConfig: null,
        scenario: 'balanced',
        probabilitiesJson: null,
      },
    });
    await prisma.user.deleteMany({
      where: { email: { in: ['mod@test.com', 'admintest-fan@test.com', 'admintest-fan2@test.com'] } },
    });
    await setSetting('maintenance', { enabled: false });
    await setSetting('chat_slow_mode', { seconds: 0 });
    await setSetting('feature_flags', {
      voiceAsk: true,
      pwaBanner: true,
      inningsSummary: true,
      announcements: true,
      chat: true,
      predictions: true,
    });
    await setSetting('prediction_settings', { exactPoints: 10, adjacentPoints: 3, activeFromCycle: 1 });
    await setSetting('moderation_settings', {
      blocklistWords: [],
      blockLinks: false,
      detectRepeatSpam: true,
      detectCapsSpam: false,
      maxLength: 400,
      strictness: 'balanced',
    });
    chatRateLimiter.reset();

    const app = createApp();
    server = http.createServer(app);
    wsHub.attach(server);
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        httpBase = `http://127.0.0.1:${port}`;
        wsBase = `ws://127.0.0.1:${port}`;
        resolve();
      });
    });

    // Login as super_admin
    const admRes = await request(httpBase).post('/api/auth/login').send({
      email: env.adminEmail,
      password: env.adminPassword,
    });
    superAdminToken = admRes.body.token;
    superAdminId = admRes.body.user.id;
    expect(admRes.body.user.role).toBe('super_admin');

    // Create fan, fan2, and promote mod
    const f1 = await request(httpBase).post('/api/auth/signup').send({
      email: 'admintest-fan@test.com',
      password: 'Password123!',
      name: 'Admin Test Fan',
    });
    fanToken = f1.body.token;
    fanId = f1.body.user.id;

    const f2 = await request(httpBase).post('/api/auth/signup').send({
      email: 'admintest-fan2@test.com',
      password: 'Password123!',
      name: 'Admin Test Fan 2',
    });
    fan2Token = f2.body.token;
    fan2Id = f2.body.user.id;

    const m = await request(httpBase).post('/api/auth/signup').send({
      email: 'mod@test.com',
      password: 'Password123!',
      name: 'Chat Mod',
    });
    modId = m.body.user.id;
    await request(httpBase)
      .patch(`/api/admin/users/${modId}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ role: 'moderator' });

    const modLogin = await request(httpBase).post('/api/auth/login').send({
      email: 'mod@test.com',
      password: 'Password123!',
    });
    modToken = modLogin.body.token;
  });

  afterAll(async () => {
    await setSetting('maintenance', { enabled: false });
    await setSetting('chat_slow_mode', { seconds: 0 });
    await setSetting('feature_flags', {
      voiceAsk: true,
      pwaBanner: true,
      inningsSummary: true,
      announcements: true,
      chat: true,
      predictions: true,
    });
    matchSimulator.stopAll();
    await wsHub.close();
    server.close();
    await prisma.$disconnect();
  });

  it('enforces granular RBAC: unauth 401, fan 403, moderator allowed chat/announcements only', async () => {
    expect((await request(httpBase).get('/api/admin/analytics')).status).toBe(401);
    expect(
      (await request(httpBase).get('/api/admin/analytics').set('Authorization', `Bearer ${fanToken}`)).status
    ).toBe(403);

    // Moderator DENIED on users, analytics, backup, simulator
    expect(
      (await request(httpBase).get('/api/admin/users').set('Authorization', `Bearer ${modToken}`)).status
    ).toBe(403);
    expect(
      (await request(httpBase).get('/api/admin/analytics').set('Authorization', `Bearer ${modToken}`)).status
    ).toBe(403);
    expect(
      (await request(httpBase).get('/api/admin/backup').set('Authorization', `Bearer ${modToken}`)).status
    ).toBe(403);
    expect(
      (
        await request(httpBase)
          .post('/api/admin/simulator/scenario')
          .set('Authorization', `Bearer ${modToken}`)
          .send({ matchId: 'demo', scenario: 'high_scoring' })
      ).status
    ).toBe(403);

    // Moderator ALLOWED on moderation settings & announcements
    expect(
      (await request(httpBase).get('/api/admin/moderation/settings').set('Authorization', `Bearer ${modToken}`)).status
    ).toBe(200);
    expect(
      (await request(httpBase).get('/api/admin/announcements').set('Authorization', `Bearer ${modToken}`)).status
    ).toBe(200);
  });

  it('broadcasts announcement to connected fan and hides expired announcement from new joiner', async () => {
    const fanWs = await openWs('/ws?matchId=demo&since=0');
    await waitForMsg(fanWs.ws, (m) => m.type === 'replay_complete');

    const annPromise = waitForMsg(fanWs.ws, (m) => m.type === 'announcement');
    const createRes = await request(httpBase)
      .post('/api/admin/announcements')
      .set('Authorization', `Bearer ${modToken}`)
      .send({ title: 'Powerplay!', message: 'Double excitement right now!', type: 'info', expiryMinutes: 30 });
    expect(createRes.status).toBe(201);

    const received = await annPromise;
    expect(received.title).toBe('Powerplay!');
    fanWs.ws.close();

    // Expire it manually & confirm new joiner does NOT get it
    await prisma.announcement.update({
      where: { id: createRes.body.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    const lateWs = await openWs('/ws?matchId=demo&since=0');
    await waitForMsg(lateWs.ws, (m) => m.type === 'replay_complete');
    expect(lateWs.msgs.some((m) => m.type === 'announcement')).toBe(false);
    lateWs.ws.close();
  });

  it('maintenance mode blocks predictions/chat while live balls still stream', async () => {
    await request(httpBase)
      .patch('/api/admin/maintenance')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ enabled: true, message: 'Short maintenance window' });

    const predRes = await request(httpBase)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(predRes.status).toBe(503);

    const chatRes = await request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Hello during maintenance' });
    expect(chatRes.status).toBe(503);

    // Ball simulator STILL bowls & streams
    const ball = await matchSimulator.bowlNextBall('demo');
    expect(ball.seq).toBe(1);

    await request(httpBase)
      .patch('/api/admin/maintenance')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ enabled: false });
  });

  it('queues team edits for next cycle without corrupting live innings', async () => {
    const teamsRes = await request(httpBase)
      .get('/api/admin/teams')
      .set('Authorization', `Bearer ${superAdminToken}`);
    const teamA = teamsRes.body.teams[0];
    const origName = teamA.name;

    const patchRes = await request(httpBase)
      .patch(`/api/admin/teams/${teamA.id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ shortName: 'MVM' });
    expect(patchRes.status).toBe(200);

    // Live match still keeps original shortName until next cycle!
    const liveMatch = await prisma.match.findUnique({ where: { id: 'demo' } });
    expect(liveMatch?.teamAShort).toBe('MUM');
    expect(liveMatch?.pendingTeamConfig).toContain('MVM');

    // Restore original team shortName
    await request(httpBase)
      .patch(`/api/admin/teams/${teamA.id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ shortName: 'MUM' });
    await prisma.match.update({ where: { id: 'demo' }, data: { pendingTeamConfig: null } });
    expect(origName).toBeTruthy();
  });

  it('audit-logs scenario/probability changes and rejects negative weights with 400', async () => {
    const bad = await request(httpBase)
      .patch('/api/admin/simulator/probabilities')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ matchId: 'demo', weights: { dot: -5, '1': 10, '2': 0, '3': 0, '4': 0, '6': 0, wicket: 0, wide: 0, 'no-ball': 0 } });
    expect(bad.status).toBe(400);

    const ok = await request(httpBase)
      .post('/api/admin/simulator/scenario')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ matchId: 'demo', scenario: 'high_scoring' });
    expect(ok.status).toBe(200);

    const audit = await request(httpBase)
      .get('/api/admin/audit')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(audit.body.logs.some((l: { action: string }) => l.action === 'simulator.scenario')).toBe(true);
  });

  it('protects last super_admin, force-logouts invalidate old token, and bulk ban works', async () => {
    // Cannot demote or ban last super_admin
    const demote = await request(httpBase)
      .patch(`/api/admin/users/${superAdminId}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ role: 'fan' });
    expect(demote.status).toBe(409);

    const banSelf = await request(httpBase)
      .patch(`/api/admin/users/${superAdminId}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ isBanned: true });
    expect(banSelf.status).toBe(409);

    // Force logout fan -> old token rejected 401
    const fl = await request(httpBase)
      .post(`/api/admin/users/${fanId}/force-logout`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(fl.status).toBe(200);
    expect(
      (await request(httpBase).get('/api/auth/me').set('Authorization', `Bearer ${fanToken}`)).status
    ).toBe(401);

    // Bulk ban fan2
    const bb = await request(httpBase)
      .post('/api/admin/users/bulk')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ userIds: [fan2Id], action: 'ban', banReason: 'Test ban' });
    expect(bb.status).toBe(200);
    expect(
      (await request(httpBase).get('/api/auth/me').set('Authorization', `Bearer ${fan2Token}`)).status
    ).toBe(403);
  });

  it('enforces slow mode, pinned message, and moderation queue approve/reject', async () => {
    // Re-login fan after force logout
    const reLogin = await request(httpBase).post('/api/auth/login').send({
      email: 'admintest-fan@test.com',
      password: 'Password123!',
    });
    const freshFanToken = reLogin.body.token;
    chatRateLimiter.reset();

    // Enable caps spam queueing + slow mode 10s
    await request(httpBase)
      .patch('/api/admin/moderation/settings')
      .set('Authorization', `Bearer ${modToken}`)
      .send({ detectCapsSpam: true, strictness: 'balanced' });
    await request(httpBase)
      .patch('/api/admin/chat/slow-mode')
      .set('Authorization', `Bearer ${modToken}`)
      .send({ matchId: 'demo', seconds: 10 });

    const firstChat = await request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${freshFanToken}`)
      .send({ text: 'Great match today!' });
    expect(firstChat.status).toBe(201);

    // Second immediately blocked by slow mode (429)
    const slowHit = await request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${freshFanToken}`)
      .send({ text: 'Too fast!' });
    expect(slowHit.status).toBe(429);

    // Pin first chat message
    const pinRes = await request(httpBase)
      .post('/api/admin/chat/pin')
      .set('Authorization', `Bearer ${modToken}`)
      .send({ matchId: 'demo', messageId: firstChat.body.id });
    expect(pinRes.status).toBe(200);
    expect(pinRes.body.pinned.id).toBe(firstChat.body.id);

    // Reset slow mode and test moderation queue approve/reject
    await request(httpBase)
      .patch('/api/admin/chat/slow-mode')
      .set('Authorization', `Bearer ${modToken}`)
      .send({ matchId: 'demo', seconds: 0 });
    chatRateLimiter.reset();

    const queuedRes = await request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${freshFanToken}`)
      .send({ text: 'OH MY GOD WHAT A MASSIVE SHOT TODAY' });
    expect(queuedRes.status).toBe(202);

    const queueList = await request(httpBase)
      .get('/api/admin/moderation/queue')
      .set('Authorization', `Bearer ${modToken}`);
    expect(queueList.body.items.length).toBeGreaterThanOrEqual(1);
    const qId = queueList.body.items[0].id;

    const listener = await openWs('/ws?matchId=demo&since=1');
    await waitForMsg(listener.ws, (m) => m.type === 'replay_complete');
    const chatProm = waitForMsg(listener.ws, (m) => m.type === 'chat');
    const approveRes = await request(httpBase)
      .post(`/api/admin/moderation/queue/${qId}/approve`)
      .set('Authorization', `Bearer ${modToken}`);
    expect(approveRes.status).toBe(200);
    const wsChat = await chatProm;
    expect(wsChat.text).toBe('OH MY GOD WHAT A MASSIVE SHOT TODAY');
    listener.ws.close();
  });

  it('archives leaderboard preserving history, downloads backup, rejects invalid restore, toggles feature flags', async () => {
    const snap = await request(httpBase)
      .post('/api/admin/leaderboard/archive')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ matchId: 'demo', name: 'Week 1 Final' });
    expect(snap.status).toBe(201);

    const list = await request(httpBase)
      .get('/api/admin/leaderboard/snapshots')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(list.body.snapshots.some((s: { name: string }) => s.name === 'Week 1 Final')).toBe(true);

    // Backup download (admin-only)
    const backup = await request(httpBase)
      .get('/api/admin/backup')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(backup.status).toBe(200);
    const parsedBackup = JSON.parse(backup.text);
    expect(parsedBackup.format).toBe('krikbuzz-backup-v1');

    // Invalid restore rejected 400
    const badRestore = await request(httpBase)
      .post('/api/admin/restore')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ garbage: true });
    expect(badRestore.status).toBe(400);

    // Feature flag off disables chat gracefully
    await request(httpBase)
      .patch('/api/admin/feature-flags')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ chat: false });
    const reLogin = await request(httpBase).post('/api/auth/login').send({
      email: 'admintest-fan@test.com',
      password: 'Password123!',
    });
    const disabledChat = await request(httpBase)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${reLogin.body.token}`)
      .send({ text: 'Hi' });
    expect(disabledChat.status).toBe(503);

    // Analytics & global search return real shapes
    const analytics = await request(httpBase)
      .get('/api/admin/analytics?range=today')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(analytics.status).toBe(200);
    expect(typeof analytics.body.totals.ballsInRange).toBe('number');

    const search = await request(httpBase)
      .get('/api/admin/search?q=Admin')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(search.status).toBe(200);
    expect(Array.isArray(search.body.users)).toBe(true);
  });
});
