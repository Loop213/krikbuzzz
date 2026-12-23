import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { matchSimulator } from '../services/simulator.js';

export const simulateRouter = Router();

const simulateBodySchema = z
  .object({
    action: z.enum(['step', 'start', 'pause', 'speed']).optional().default('step'),
    intervalMs: z.coerce.number().int().min(250).max(30000).optional(),
    count: z.coerce.number().int().min(1).max(24).optional().default(1),
  })
  .optional()
  .default({ action: 'step', count: 1 });

simulateRouter.post(
  '/matches/:id/simulate',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const parsed = simulateBodySchema.parse(req.body ?? {});

    if (parsed.action === 'start') {
      const status = matchSimulator.start(matchId, parsed.intervalMs);
      res.json({ ok: true, action: 'start', simulator: status });
      return;
    }

    if (parsed.action === 'pause') {
      const status = matchSimulator.pause(matchId);
      res.json({ ok: true, action: 'pause', simulator: status });
      return;
    }

    if (parsed.action === 'speed') {
      if (!parsed.intervalMs) {
        throw new AppError(400, 'intervalMs is required for speed action', 'VALIDATION_ERROR');
      }
      const status = matchSimulator.setSpeed(matchId, parsed.intervalMs);
      res.json({ ok: true, action: 'speed', simulator: status });
      return;
    }

    // Default: step (bowl `count` balls, usually 1)
    const bowled = [];
    for (let i = 0; i < parsed.count; i++) {
      const ball = await matchSimulator.bowlNextBall(matchId);
      bowled.push(ball);
    }

    res.json({
      ok: true,
      action: 'step',
      ball: bowled[bowled.length - 1],
      balls: bowled,
      simulator: matchSimulator.getStatus(matchId),
    });
  })
);
