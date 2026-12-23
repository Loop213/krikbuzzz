import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { getLeaderboard, isValidBucket } from '../services/predictions.js';

export const predictionsRouter = Router();

const createPredictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(20),
  bucket: z.string(),
});

predictionsRouter.post(
  '/matches/:id/predictions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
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

    // Lock check 1: if match is already in innings 2, innings 1 is locked
    if (match.currentInnings > parsed.innings) {
      throw new AppError(
        422,
        `Predictions for innings ${parsed.innings} over ${parsed.over} are locked because that innings has already finished.`,
        'OVER_LOCKED'
      );
    }

    // Lock check 2: over is locked once the first legal ball of that over has been bowled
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
      throw new AppError(
        422,
        `Predictions for innings ${parsed.innings} over ${parsed.over} are locked because that over has already started.`,
        'OVER_LOCKED'
      );
    }

    // Duplicate check: one prediction per user per innings+over in the current cycle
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

    const prediction = await prisma.prediction.create({
      data: {
        matchId,
        userId: req.user!.id,
        matchCycle: match.currentCycle,
        innings: parsed.innings,
        over: parsed.over,
        bucket: parsed.bucket,
        status: 'pending',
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
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const leaderboard = await getLeaderboard(matchId);
    res.json(leaderboard);
  })
);
