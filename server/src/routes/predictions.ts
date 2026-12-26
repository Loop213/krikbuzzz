import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { getLeaderboard, isValidBucket } from '../services/predictions.js';
import { getSetting } from '../services/settings.js';
import { raiseSuspiciousFlag } from '../services/audit.js';
import { apiCache } from '../services/cache.js';

export const predictionsRouter = Router();

const createPredictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(20),
  bucket: z.string(),
});

const lateAttempts = new Map<string, number>();

predictionsRouter.post(
  '/matches/:id/predictions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);

    // Check maintenance mode & feature flag
    const [maint, flags] = await Promise.all([
      getSetting('maintenance'),
      getSetting('feature_flags'),
    ]);
    if (maint.enabled) {
      throw new AppError(503, maint.message || 'Predictions are paused during maintenance.', 'MAINTENANCE_MODE');
    }
    if (!flags.predictions) {
      throw new AppError(503, 'Predictions are currently disabled by an admin.', 'FEATURE_DISABLED');
    }

    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const parsed = createPredictionSchema.parse(req.body);

    if (!isValidBucket(parsed.bucket)) {
      throw new AppError(400, 'bucket must be one of "0-5", "6-10", "11+"', 'INVALID_BUCKET');
    }

    if (parsed.over > match.oversLimit) {
      throw new AppError(400, `over must be between 1 and ${match.oversLimit}`, 'INVALID_OVER');
    }

    if (match.currentInnings > parsed.innings) {
      throw new AppError(
        422,
        `Predictions for innings ${parsed.innings} over ${parsed.over} are locked because that innings has already finished.`,
        'OVER_LOCKED'
      );
    }

    const legalBallCount = await prisma.ball.count({
      where: {
        matchId,
        matchCycle: match.currentCycle,
        innings: parsed.innings,
        over: parsed.over,
        legalBall: true,
      },
    });

    if (legalBallCount >= 1) {
      const count = (lateAttempts.get(req.user!.id) || 0) + 1;
      lateAttempts.set(req.user!.id, count);
      if (count >= 3) {
        void raiseSuspiciousFlag({
          userId: req.user!.id,
          reason: `Repeated late prediction attempts (${count}x after over lock)`,
          severity: 'medium',
        });
      }
      throw new AppError(
        422,
        `Predictions for innings ${parsed.innings} over ${parsed.over} are locked because that over has already started.`,
        'OVER_LOCKED'
      );
    }

    const existing = await prisma.prediction.findUnique({
      where: {
        matchId_userId_matchCycle_innings_over: {
          matchId,
          userId: req.user!.id,
          matchCycle: match.currentCycle,
          innings: parsed.innings,
          over: parsed.over,
        },
      },
    });

    if (existing) {
      throw new AppError(
        409,
        `You have already submitted a prediction for innings ${parsed.innings} over ${parsed.over}.`,
        'DUPLICATE_PREDICTION'
      );
    }

    const fwd = req.headers['x-forwarded-for'];
    const ip =
      typeof fwd === 'string' && fwd.length > 0
        ? fwd.split(',')[0].trim().slice(0, 64)
        : (req.ip || '').slice(0, 64);

    const prediction = await prisma.prediction.create({
      data: {
        matchId,
        userId: req.user!.id,
        matchCycle: match.currentCycle,
        innings: parsed.innings,
        over: parsed.over,
        bucket: parsed.bucket,
        status: 'pending',
        ipAddress: ip || null,
      },
    });

    res.status(201).json({
      id: prediction.id,
      matchId: prediction.matchId,
      userId: prediction.userId,
      matchCycle: prediction.matchCycle,
      innings: prediction.innings,
      over: prediction.over,
      bucket: prediction.bucket,
      status: prediction.status,
      pointsAwarded: prediction.pointsAwarded,
      createdAt: prediction.createdAt.toISOString(),
    });
  })
);

predictionsRouter.get(
  '/matches/:id/predictions/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true, currentCycle: true },
    });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const list = await prisma.prediction.findMany({
      where: {
        matchId,
        userId: req.user!.id,
        matchCycle: match.currentCycle,
        isArchived: false,
      },
      orderBy: [{ innings: 'desc' }, { over: 'desc' }],
    });

    res.json({
      predictions: list.map((p) => ({
        id: p.id,
        innings: p.innings,
        over: p.over,
        bucket: p.bucket,
        status: p.status,
        actualRuns: p.actualRuns,
        pointsAwarded: p.pointsAwarded,
        createdAt: p.createdAt.toISOString(),
      })),
    });
  })
);

predictionsRouter.get(
  '/matches/:id/leaderboard',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const leaderboard = await apiCache.getOrSet(`match:${matchId}:leaderboard`, 2000, async () => {
      const match = await prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true },
      });
      if (!match) return null;
      return getLeaderboard(matchId);
    });
    if (!leaderboard) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    res.json(leaderboard);
  })
);
