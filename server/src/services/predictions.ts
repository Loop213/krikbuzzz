import { prisma } from '../db/prisma.js';
import { getSetting } from './settings.js';
import { retryTransientDbOp, sanitizeDbErrorMessage } from '../db/dbUtils.js';
import { env } from '../config/env.js';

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

export function calculatePredictionPoints(
  predicted: PredictionBucket,
  actualRuns: number,
  exactPoints = 10,
  adjacentPoints = 3
): number {
  const actualBucket = getBucketForRuns(actualRuns);
  if (predicted === actualBucket) return exactPoints;

  const predIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (Math.abs(predIdx - actualIdx) === 1) return adjacentPoints;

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

export async function getLeaderboard(matchId: string, includeArchived = false): Promise<LeaderboardEntry[]> {
  const settings = await getSetting('prediction_settings');

  const scored = await prisma.prediction.findMany({
    where: {
      matchId,
      status: 'scored',
      ...(includeArchived ? {} : { isArchived: false, matchCycle: { gte: settings.activeFromCycle } }),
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
    if (row.pointsAwarded === settings.exactPoints) existing.exactHits += 1;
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
  const settings = await getSetting('prediction_settings');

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

  const prepared = pending.map((pred) => {
    const bucket = isValidBucket(pred.bucket) ? pred.bucket : '0-5';
    const points = calculatePredictionPoints(
      bucket,
      actualRuns,
      settings.exactPoints,
      settings.adjacentPoints
    );
    return { pred, points };
  });

  // Batch array transaction sends all updates in a single atomic pipeline (no long-held interactive tx)
  const { result: batchCounts } = await retryTransientDbOp(
    async () =>
      prisma.$transaction(
        prepared.map(({ pred, points }) =>
          prisma.prediction.updateMany({
            where: { id: pred.id, status: 'pending' },
            data: {
              status: 'scored',
              actualRuns,
              pointsAwarded: points,
              scoredAt: now,
            },
          })
        )
      ),
    {
      maxRetries: env.prismaMaxRetries,
      onRetry: (attempt, err, delayMs) => {
        console.warn(
          JSON.stringify({
            event: 'prediction_scoring_retry',
            matchId,
            over,
            innings,
            attempt,
            delayMs,
            error: sanitizeDbErrorMessage(err),
          })
        );
      },
    }
  );

  for (let i = 0; i < prepared.length; i++) {
    if (batchCounts[i]?.count === 1) {
      results.push({
        userId: prepared[i].pred.userId,
        bucket: prepared[i].pred.bucket,
        pointsAwarded: prepared[i].points,
      });
    }
  }

  return {
    scoredCount: results.length,
    actualRuns,
    actualBucket,
    results,
  };
}
