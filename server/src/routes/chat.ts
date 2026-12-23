import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { chatRateLimiter, moderateMessage } from '../services/moderation.js';
import { wsHub } from '../services/wsHub.js';

export const chatRouter = Router();

const chatBodySchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(400, 'Message must be 400 characters or fewer'),
});

chatRouter.get(
  '/matches/:id/chat',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const messages = await prisma.chatMessage.findMany({
      where: { matchId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({
      messages: messages.reverse().map((m) => ({
        id: m.id,
        matchId: m.matchId,
        userId: m.userId,
        userName: m.userName,
        text: m.text,
        createdAt: m.createdAt.toISOString(),
      })),
    });
  })
);

chatRouter.post(
  '/matches/:id/chat',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const parsed = chatBodySchema.parse(req.body);

    // Rate limit: max 5 messages per user per 10 seconds
    const rate = chatRateLimiter.check(req.user!.id);
    if (!rate.allowed) {
      const retryAfterSeconds = Math.ceil(rate.retryAfterMs / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: `Rate limit exceeded. Max 5 messages per 10 seconds. Please retry in ${retryAfterSeconds}s.`,
        code: 'RATE_LIMITED',
        retryAfterSeconds,
      });
      return;
    }

    // AI moderation + local blocklist fallback (fast, never hangs)
    const mod = await moderateMessage(parsed.text);
    if (!mod.allowed) {
      throw new AppError(
        422,
        mod.reason || 'Message blocked by content moderation.',
        'MODERATION_BLOCKED'
      );
    }

    const saved = await prisma.chatMessage.create({
      data: {
        matchId,
        userId: req.user!.id,
        userName: req.user!.name,
        text: parsed.text,
      },
    });

    const payload = {
      type: 'chat' as const,
      id: saved.id,
      matchId: saved.matchId,
      userId: saved.userId,
      userName: saved.userName,
      text: saved.text,
      createdAt: saved.createdAt.toISOString(),
    };

    wsHub.broadcast(matchId, payload);

    res.status(201).json(payload);
  })
);
