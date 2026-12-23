import { prisma } from '../db/prisma.js';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

export function isValidBucket(value: unknown): value is PredictionBucket {
  return typeof value === 'string' && (PREDICTION_BUCKETS as readonly string[]).includes(value);
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function calculatePredictionPoints(predicted: PredictionBucket, actualRuns: number): number {
  const actualBucket = getBucketForRuns(actualRuns);
  if (predicted === actualBucket) return 10;

  const predIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (Math.abs(predIdx - actualIdx) === 1) return 3;

  return 0;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  exactHits: number;
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const scored = await prisma.prediction.findMany({
    where: {
      matchId,
      status: 'scored',
    },
    select: {
      userId: true,
      pointsAwarded: true,
      user: {
        select: { name: true },
      },
    },
  });

  const stats = new Map<
    string,
    { userId: string; name: string; points: number; predictions: number; exactHits: number }
  >();

  for (const row of scored) {
    const existing = stats.get(row.userId) || {
      userId: row.userId,
      name: row.user.name,
      points: 0,
      predictions: 0,
      exactHits: 0,
    };
    existing.points += row.pointsAwarded;
    existing.predictions += 1;
    if (row.pointsAwarded === 10) existing.exactHits += 1;
    stats.set(row.userId, existing);
  }

  const sorted = Array.from(stats.values()).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.exactHits !== a.exactHits) return b.exactHits - a.exactHits;
    return a.name.localeCompare(b.name);
  });

  return sorted.map((entry, idx) => ({
    rank: idx + 1,
    ...entry,
  }));
}

/**
 * Scores all pending predictions for a completed over idempotently.
 * Safe to invoke multiple times (e.g., on restart) — each prediction is scored strictly once.
 */
export async function scoreCompletedOver(params: {
  matchId: string;
  matchCycle: number;
  innings: number;
  over: number;
}): Promise<{
  scoredCount: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
  results: Array<{ userId: string; bucket: string; pointsAwarded: number }>;
}> {
  const { matchId, matchCycle, innings, over } = params;

  const ballsInOver = await prisma.ball.findMany({
    where: { matchId, matchCycle, innings, over },
    select: { runs: true },
  });

  const actualRuns = ballsInOver.reduce((sum, b) => sum + b.runs, 0);
  const actualBucket = getBucketForRuns(actualRuns);

  const pending = await prisma.prediction.findMany({
    where: {
      matchId,
      matchCycle,
      innings,
      over,
      status: 'pending',
    },
    select: { id: true, userId: true, bucket: true },
  });

  if (pending.length === 0) {
    return { scoredCount: 0, actualRuns, actualBucket, results: [] };
  }

  const results: Array<{ userId: string; bucket: string; pointsAwarded: number }> = [];
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    for (const pred of pending) {
      const bucket = isValidBucket(pred.bucket) ? pred.bucket : '0-5';
      const points = calculatePredictionPoints(bucket, actualRuns);
      // Conditional update guarantees idempotency under concurrency or restarts
      const updated = await tx.prediction.updateMany({
        where: { id: pred.id, status: 'pending' },
        data: {
          status: 'scored',
          actualRuns,
          pointsAwarded: points,
          scoredAt: now,
        },
      });
      if (updated.count === 1) {
        results.push({ userId: pred.userId, bucket: pred.bucket, pointsAwarded: points });
      }
    }
  });

  return {
    scoredCount: results.length,
    actualRuns,
    actualBucket,
    results,
  };
}
