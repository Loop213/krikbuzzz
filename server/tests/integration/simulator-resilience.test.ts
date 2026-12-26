import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData, DEMO_TEAM_A, DEMO_TEAM_B } from '../../src/db/seed.js';
import { matchSimulator } from '../../src/services/simulator.js';
import { getSetting, setSetting, clearSettingsCache } from '../../src/services/settings.js';
import { isTransientDbError, isUncertainCommitError, retryTransientDbOp } from '../../src/db/dbUtils.js';
import { scoreCompletedOver } from '../../src/services/predictions.js';
import { wsHub } from '../../src/services/wsHub.js';
import { formatOvers } from '../../src/services/scorecard.js';
import { env } from '../../src/config/env.js';

async function createTestMatch(id: string) {
  await prisma.match.upsert({
    where: { id },
    update: {},
    create: {
      id,
      title: `Resilience Test ${id}`,
      teamA: DEMO_TEAM_A.name,
      teamB: DEMO_TEAM_B.name,
      teamAShort: DEMO_TEAM_A.short,
      teamBShort: DEMO_TEAM_B.short,
      teamAPlayers: JSON.stringify(DEMO_TEAM_A.players),
      teamBPlayers: JSON.stringify(DEMO_TEAM_B.players),
      oversLimit: 20,
      status: 'paused',
      currentCycle: 1,
      currentInnings: 1,
      lastSeq: 0,
    },
  });
}

const ORIGINAL_TRANSACTION = prisma.$transaction.bind(prisma);

async function withMockedTransaction<T>(
  impl: (origTx: typeof prisma.$transaction, ...args: unknown[]) => Promise<unknown>,
  fn: () => Promise<T>
): Promise<T> {
  Object.defineProperty(prisma, '$transaction', {
    configurable: true,
    writable: true,
    value: (...args: unknown[]) => impl(ORIGINAL_TRANSACTION, ...args),
  });
  try {
    return await fn();
  } finally {
    Object.defineProperty(prisma, '$transaction', {
      configurable: true,
      writable: true,
      value: ORIGINAL_TRANSACTION,
    });
  }
}

describe('Simulator P2028 Resilience, Concurrency & Accuracy Tests', () => {
  const matchIds = ['sim_res_100', 'sim_res_m1', 'sim_res_m2', 'sim_res_p2028', 'sim_res_overlap', 'sim_res_rollback'];

  beforeAll(async () => {
    await ensureSeedData();
    for (const id of matchIds) {
      await prisma.ball.deleteMany({ where: { matchId: id } });
      await prisma.match.deleteMany({ where: { id } });
      await createTestMatch(id);
    }
  });

  afterAll(async () => {
    matchSimulator.stopAll();
    vi.restoreAllMocks();
    for (const id of matchIds) {
      await prisma.ball.deleteMany({ where: { matchId: id } });
      await prisma.match.deleteMany({ where: { id } });
    }
    await prisma.$disconnect();
  });

  it('classifies transient & uncertain-commit Prisma errors accurately', () => {
    const p2028 = Object.assign(new Error('Transaction already closed: A commit cannot be executed'), { code: 'P2028' });
    const p1001 = Object.assign(new Error("Can't reach database server"), { code: 'P1001' });
    const p2002 = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

    expect(isTransientDbError(p2028)).toBe(true);
    expect(isUncertainCommitError(p2028)).toBe(true);
    expect(isTransientDbError(p1001)).toBe(true);
    expect(isTransientDbError(p2002)).toBe(false);
    expect(isUncertainCommitError(p2002)).toBe(false);
  });

  it('retries transient DB failures with bounded exponential backoff and stops after maxRetries', async () => {
    let calls = 0;
    const ok = await retryTransientDbOp(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw Object.assign(new Error('Transaction already closed'), { code: 'P2028' });
        }
        return 'recovered';
      },
      { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 }
    );
    expect(ok.result).toBe('recovered');
    expect(ok.retries).toBe(2);

    let failCalls = 0;
    await expect(
      retryTransientDbOp(
        async () => {
          failCalls += 1;
          throw Object.assign(new Error('Connection reset'), { code: 'P1017' });
        },
        { maxRetries: 2, baseDelayMs: 5, maxDelayMs: 10 }
      )
    ).rejects.toThrow();
    expect(failCalls).toBe(3); // 1 initial + 2 retries
  });

  it('recovers from P2028 uncertain commit WITHOUT creating duplicate balls', async () => {
    const matchId = 'sim_res_p2028';
    const broadcastSpy = vi.spyOn(wsHub, 'broadcastBall');
    let injected = false;

    try {
      await withMockedTransaction(
        async (origTx, ...args) => {
          // Execute the real transaction so the ball IS actually committed on DB...
          const result = await (origTx as (...a: unknown[]) => Promise<unknown>)(...args);
          if (!injected) {
            injected = true;
            // ...then simulate client-side P2028 commit-timeout response!
            throw Object.assign(
              new Error('Transaction already closed: A commit cannot be executed on an expired transaction.'),
              { code: 'P2028' }
            );
          }
          return result;
        },
        async () => {
          const recovered = await matchSimulator.bowlNextBall(matchId, {
            kind: '4',
            legalBall: true,
            runs: 4,
            batRuns: 4,
            extraRuns: 0,
            extraType: null,
            wicket: false,
            wicketType: null,
          });

          expect(injected).toBe(true);
          expect(recovered.seq).toBe(1);
          expect(recovered.runs).toBe(4);

          const balls = await prisma.ball.findMany({ where: { matchId } });
          expect(balls.length).toBe(1); // Strictly NO duplicate!
          const match = await prisma.match.findUnique({ where: { id: matchId } });
          expect(match?.lastSeq).toBe(1);

          const callsForMatch = broadcastSpy.mock.calls.filter(([id]) => id === matchId);
          expect(callsForMatch.length).toBe(1);
        }
      );
    } finally {
      broadcastSpy.mockRestore();
    }
  });

  it('rolls back cleanly on non-transient failure and recovers on the next ball', async () => {
    const matchId = 'sim_res_rollback';
    let failOnce = true;

    await withMockedTransaction(
      async (origTx, ...args) => {
        if (failOnce) {
          failOnce = false;
          throw Object.assign(new Error('Simulated constraint violation'), { code: 'P2003' });
        }
        return (origTx as (...a: unknown[]) => Promise<unknown>)(...args);
      },
      async () => {
        await expect(
          matchSimulator.bowlNextBall(matchId, {
            kind: '6',
            legalBall: true,
            runs: 6,
            batRuns: 6,
            extraRuns: 0,
            extraType: null,
            wicket: false,
            wicketType: null,
          })
        ).rejects.toThrow('Simulated constraint violation');

        expect(await prisma.ball.count({ where: { matchId } })).toBe(0);
        expect((await prisma.match.findUnique({ where: { id: matchId } }))?.lastSeq).toBe(0);

        // Next ball succeeds cleanly with seq=1
        const next = await matchSimulator.bowlNextBall(matchId, {
          kind: '1',
          legalBall: true,
          runs: 1,
          batRuns: 1,
          extraRuns: 0,
          extraType: null,
          wicket: false,
          wicketType: null,
        });
        expect(next.seq).toBe(1);
        expect(next.totalRuns).toBe(1);
      }
    );
  });

  it('skips overlapping scheduled ticks instead of piling up concurrent transactions', async () => {
    const matchId = 'sim_res_overlap';

    await withMockedTransaction(
      async (origTx, ...args) => {
        // Simulate slow DB response (260ms) while interval is 250ms
        await new Promise((r) => setTimeout(r, 260));
        return (origTx as (...a: unknown[]) => Promise<unknown>)(...args);
      },
      async () => {
        matchSimulator.start(matchId, 250);
        const slowCall = matchSimulator.bowlNextBall(matchId);
        await new Promise((r) => setTimeout(r, 400));
        await slowCall;
        matchSimulator.pause(matchId);

        const balls = await prisma.ball.findMany({ where: { matchId }, orderBy: { seq: 'asc' } });
        const seqs = balls.map((b) => b.seq);
        expect(seqs).toEqual(seqs.map((_, i) => i + 1));
      }
    );
    matchSimulator.pause(matchId);
  });

  it('runs multiple matches simultaneously without cross-talk or duplicate sequences', async () => {
    const countPerMatch = 10;
    const tasks: Array<Promise<unknown>> = [];
    for (let i = 0; i < countPerMatch; i++) {
      tasks.push(
        matchSimulator.bowlNextBall('sim_res_m1', {
          kind: '1',
          legalBall: true,
          runs: 1,
          batRuns: 1,
          extraRuns: 0,
          extraType: null,
          wicket: false,
          wicketType: null,
        })
      );
      tasks.push(
        matchSimulator.bowlNextBall('sim_res_m2', {
          kind: '2',
          legalBall: true,
          runs: 2,
          batRuns: 2,
          extraRuns: 0,
          extraType: null,
          wicket: false,
          wicketType: null,
        })
      );
    }
    await Promise.all(tasks);

    const b1 = await prisma.ball.findMany({ where: { matchId: 'sim_res_m1' }, orderBy: { seq: 'asc' } });
    const b2 = await prisma.ball.findMany({ where: { matchId: 'sim_res_m2' }, orderBy: { seq: 'asc' } });

    expect(b1.length).toBe(countPerMatch);
    expect(b2.length).toBe(countPerMatch);
    expect(b1.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(b2.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(b1[b1.length - 1].totalRuns).toBe(10);
    expect(b2[b2.length - 1].totalRuns).toBe(20);
  });

  it('does not block or fail ball commits when Gemini API throws/times out', async () => {
    const prevKey = env.aiApiKey;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Gemini timeout'));
    env.aiApiKey = 'fake-test-key-never-sent';

    try {
      const saved = await matchSimulator.bowlNextBall('sim_res_p2028', {
        kind: '6',
        legalBall: true,
        runs: 6,
        batRuns: 6,
        extraRuns: 0,
        extraType: null,
        wicket: false,
        wicketType: null,
      });
      await new Promise((r) => setTimeout(r, 80));
      expect(saved.commentary.length).toBeGreaterThan(0);
      expect(saved.commentarySource).toBe('template');
    } finally {
      env.aiApiKey = prevKey;
      fetchSpy.mockRestore();
    }
  });

  it('simulates 100 consecutive balls with exact seq, runs, wickets, and overs', async () => {
    const matchId = 'sim_res_100';
    for (let i = 0; i < 100; i++) {
      await matchSimulator.bowlNextBall(matchId);
    }

    const balls = await prisma.ball.findMany({ where: { matchId }, orderBy: { seq: 'asc' } });
    expect(balls.length).toBe(100);

    // Strictly sequential 1..100, zero gaps, zero duplicates
    for (let i = 0; i < 100; i++) {
      expect(balls[i].seq).toBe(i + 1);
    }

    // Verify per-cycle/innings running totals match exact sum of balls
    let cycle = -1;
    let innings = -1;
    let runs = 0;
    let wickets = 0;
    let legal = 0;

    for (const b of balls) {
      if (b.matchCycle !== cycle || b.innings !== innings) {
        cycle = b.matchCycle;
        innings = b.innings;
        runs = 0;
        wickets = 0;
        legal = 0;
      }
      runs += b.runs;
      if (b.wicket) wickets += 1;
      if (b.legalBall) legal += 1;

      expect(b.totalRuns).toBe(runs);
      expect(b.totalWickets).toBe(wickets);
      expect(b.oversCompleted).toBe(formatOvers(legal));
    }

    const match = await prisma.match.findUnique({ where: { id: matchId } });
    expect(match?.lastSeq).toBe(100);
  });

  it('settings cache invalidates immediately on setSetting and batched prediction scoring is idempotent', async () => {
    clearSettingsCache();
    await setSetting('prediction_settings', { exactPoints: 12, adjacentPoints: 4 });
    const updated = await getSetting('prediction_settings');
    expect(updated.exactPoints).toBe(12);
    expect(updated.adjacentPoints).toBe(4);
    await setSetting('prediction_settings', { exactPoints: 10, adjacentPoints: 3 });

    // Confirm scoreCompletedOver is safe with zero pending predictions
    const res = await scoreCompletedOver({ matchId: 'sim_res_m1', matchCycle: 1, innings: 1, over: 1 });
    expect(res.scoredCount).toBe(0);
    expect(res.actualRuns).toBe(6);
  });
});
