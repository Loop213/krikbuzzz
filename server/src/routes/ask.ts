import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { toMatchMeta, type BallRecord } from '../services/scorecard.js';
import { answerMatchQuestion } from '../services/ask.js';

export const askRouter = Router();

const askSchema = z.object({
  question: z.string().trim().min(2, 'Question is required').max(300, 'Question is too long'),
});

askRouter.post(
  '/matches/:id/ask',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const parsed = askSchema.parse(req.body);

    const cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: match.currentCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    const result = await answerMatchQuestion(parsed.question, toMatchMeta(match), cycleBalls);

    res.json({
      answer: result.answer,
      refused: result.refused,
    });
  })
);
