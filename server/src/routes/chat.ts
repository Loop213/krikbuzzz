import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { chatRateLimiter, moderateMessageDetailed, rememberUserMessage } from '../services/moderation.js';
import { wsHub } from '../services/wsHub.js';
import { getSetting } from '../services/settings.js';
import { raiseAdminAlert, raiseSuspiciousFlag } from '../services/audit.js';
import { getLeaderboard } from '../services/predictions.js';
import { apiCache, invalidateChatCache } from '../services/cache.js';

export const chatRouter = Router();

const chatBodySchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(300, 'Message must be 300 characters or fewer'),
  replyToId: z.string().optional().nullable(),
});

const ALLOWED_EMOJIS = ['❤️', '🔥', '👏', '😮'] as const;

const blockedHitsByUser = new Map<string, number>();
const rateHitsByUser = new Map<string, number>();
const lastPollByUser = new Map<string, number>();
const recentBlockedGlobal: number[] = [];

async function computeUserBadge(matchId: string, userId: string, role: string): Promise<string | null> {
  if (['moderator', 'admin', 'super_admin'].includes(role)) return 'admin';
  try {
    const lb = await getLeaderboard(matchId);
    if (lb.length > 0 && lb[0].userId === userId && lb[0].points > 0) return 'top_predictor';
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } });
    if (user && Date.now() - user.createdAt.getTime() < 24 * 60 * 60_000) return 'new_fan';
  } catch {
    // ignore
  }
  return null;
}

// GET /api/matches/:id/chat?before=<id>&limit=&cycle=<n>&includeOldCycles=true
chatRouter.get(
  '/matches/:id/chat',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || '50'), 10) || 50));
    const beforeId = req.query.before ? String(req.query.before) : null;
    const includeOldCycles = String(req.query.includeOldCycles || '').toLowerCase() === 'true';
    const rawCycle = req.query.cycle !== undefined ? Number.parseInt(String(req.query.cycle), 10) : null;

    const loadChat = async () => {
      const match = await prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true, currentCycle: true },
      });
      if (!match) return null;

      const targetCycle =
        rawCycle !== null && Number.isFinite(rawCycle) && rawCycle > 0 ? rawCycle : match.currentCycle;

      let beforeDate: Date | null = null;
      if (beforeId) {
        const refMsg = await prisma.chatMessage.findUnique({
          where: { id: beforeId },
          select: { createdAt: true },
        });
        if (refMsg) beforeDate = refMsg.createdAt;
      }

      const cycleFirstBall =
        !includeOldCycles
          ? await prisma.ball.findFirst({
              where: { matchId, matchCycle: targetCycle },
              orderBy: { seq: 'asc' },
              select: { timestamp: true },
            })
          : null;

      const [messages, pinned, slowMode] = await Promise.all([
        prisma.chatMessage.findMany({
          where: {
            matchId,
            moderationStatus: 'approved',
            isArchived: false,
            ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}),
            ...(!includeOldCycles
              ? {
                  OR: [
                    { matchCycle: targetCycle },
                    ...(cycleFirstBall
                      ? [{ matchCycle: null, createdAt: { gte: cycleFirstBall.timestamp } }]
                      : []),
                  ],
                }
              : {}),
          },
          include: { reactions: true },
          orderBy: { createdAt: 'desc' },
          take: limit,
        }),
        prisma.chatMessage.findFirst({
          where: { matchId, isPinned: true },
          select: { id: true, userName: true, text: true },
        }),
        getSetting('chat_slow_mode'),
      ]);

      const replyIds = messages.map((m) => m.replyToId).filter((x): x is string => Boolean(x));
      const replies = replyIds.length
        ? await prisma.chatMessage.findMany({
            where: { id: { in: replyIds } },
            select: { id: true, userName: true, text: true },
          })
        : [];
      const replyMap = new Map(replies.map((r) => [r.id, { userName: r.userName, text: r.text }]));

      return {
        matchCycle: targetCycle,
        messages: messages.reverse().map((m) => {
          const counts: Record<string, number> = {};
          for (const r of m.reactions) counts[r.emoji] = (counts[r.emoji] || 0) + 1;
          return {
            id: m.id,
            matchId: m.matchId,
            matchCycle: m.matchCycle,
            userId: m.userId,
            userName: m.userName,
            text: m.text,
            replyToId: m.replyToId,
            replyToPreview: m.replyToId ? replyMap.get(m.replyToId) || null : null,
            badge: m.badge,
            isSystem: m.isSystem,
            reactions: counts,
            createdAt: m.createdAt.toISOString(),
          };
        }),
        pinned,
        slowModeSeconds: slowMode.seconds,
        onlineCount: wsHub.getClientCount(matchId),
        hasMore: messages.length === limit,
      };
    };

    const result =
      !beforeId && !includeOldCycles && rawCycle === null && limit === 50
        ? await apiCache.getOrSet(`match:${matchId}:chat:latest`, 1500, loadChat)
        : await loadChat();

    if (!result) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    res.json({
      ...result,
      onlineCount: wsHub.getClientCount(matchId),
    });
  })
);

chatRouter.post(
  '/matches/:id/chat',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);

    const [maint, flags, slowMode] = await Promise.all([
      getSetting('maintenance'),
      getSetting('feature_flags'),
      getSetting('chat_slow_mode'),
    ]);
    if (maint.enabled) {
      throw new AppError(503, maint.message || 'Chat is paused during maintenance.', 'MAINTENANCE_MODE');
    }
    if (!flags.chat) {
      throw new AppError(503, 'Fan chat is currently disabled by an admin.', 'FEATURE_DISABLED');
    }

    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true, currentCycle: true },
    });
    if (!match) throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');

    const parsed = chatBodySchema.parse(req.body);

    const isStaff = ['moderator', 'admin', 'super_admin'].includes(req.user!.role);
    const rate = chatRateLimiter.check(req.user!.id, Date.now(), isStaff ? 0 : slowMode.seconds);
    if (!rate.allowed) {
      const retryAfterSeconds = Math.ceil(rate.retryAfterMs / 1000);
      const hits = (rateHitsByUser.get(req.user!.id) || 0) + 1;
      rateHitsByUser.set(req.user!.id, hits);
      if (hits >= 3) {
        void raiseSuspiciousFlag({
          userId: req.user!.id,
          reason: `Hit chat rate limit ${hits} times`,
          severity: 'medium',
        });
      }
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: rate.slowModeHit
          ? `Slow mode active. Please wait ${retryAfterSeconds}s before sending another message.`
          : `Rate limit exceeded. Max 5 messages per 10 seconds. Please retry in ${retryAfterSeconds}s.`,
        code: rate.slowModeHit ? 'SLOW_MODE' : 'RATE_LIMITED',
        retryAfterSeconds,
      });
      return;
    }

    const mod = await moderateMessageDetailed(parsed.text, req.user!.id);
    if (mod.queued) {
      await prisma.moderationQueueItem.create({
        data: {
          matchId,
          userId: req.user!.id,
          userName: req.user!.name,
          text: parsed.text,
          reason: mod.reason || 'Flagged for manual moderator review',
          source: mod.source,
          status: 'pending',
        },
      });
      res.status(202).json({
        queued: true,
        message: 'Your message was sent for moderator review.',
        reason: mod.reason,
      });
      return;
    }

    if (!mod.allowed) {
      const now = Date.now();
      recentBlockedGlobal.push(now);
      const cutoff = now - 5 * 60_000;
      while (recentBlockedGlobal.length > 0 && recentBlockedGlobal[0] < cutoff) {
        recentBlockedGlobal.shift();
      }
      if (recentBlockedGlobal.length === 10) {
        void raiseAdminAlert({
          kind: 'blocked_spike',
          severity: 'warning',
          title: 'High blocked chat volume',
          message: '10+ messages were blocked by moderation in the last 5 minutes.',
        });
      }
      const userBlocked = (blockedHitsByUser.get(req.user!.id) || 0) + 1;
      blockedHitsByUser.set(req.user!.id, userBlocked);
      if (userBlocked >= 2) {
        void raiseSuspiciousFlag({
          userId: req.user!.id,
          reason: `Had ${userBlocked} messages blocked by moderation`,
          severity: 'high',
        });
      }
      throw new AppError(422, mod.reason || 'Message blocked by content moderation.', 'MODERATION_BLOCKED');
    }

    rememberUserMessage(req.user!.id, parsed.text);

    let replyToPreview: { userName: string; text: string } | null = null;
    if (parsed.replyToId) {
      const ref = await prisma.chatMessage.findUnique({
        where: { id: parsed.replyToId },
        select: { userName: true, text: true },
      });
      if (ref) replyToPreview = ref;
    }

    const badge = await computeUserBadge(matchId, req.user!.id, req.user!.role);

    const saved = await prisma.chatMessage.create({
      data: {
        matchId,
        matchCycle: match.currentCycle,
        userId: req.user!.id,
        userName: req.user!.name,
        text: parsed.text,
        replyToId: replyToPreview ? parsed.replyToId : null,
        badge,
        moderationStatus: 'approved',
      },
    });
    invalidateChatCache(matchId);

    const payload = {
      type: 'chat' as const,
      id: saved.id,
      matchId: saved.matchId,
      matchCycle: saved.matchCycle,
      userId: saved.userId,
      userName: saved.userName,
      text: saved.text,
      replyToId: saved.replyToId,
      replyToPreview,
      badge: saved.badge,
      isSystem: false,
      reactions: {},
      createdAt: saved.createdAt.toISOString(),
    };

    wsHub.broadcast(matchId, payload);
    res.status(201).json(payload);
  })
);

// Toggle emoji reaction (one reaction per user per message per emoji)
chatRouter.post(
  '/matches/:id/chat/:messageId/react',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const messageId = String(req.params.messageId);
    const parsed = z.object({ emoji: z.string() }).parse(req.body);
    if (!(ALLOWED_EMOJIS as readonly string[]).includes(parsed.emoji)) {
      throw new AppError(400, `emoji must be one of: ${ALLOWED_EMOJIS.join(' ')}`, 'INVALID_EMOJI');
    }

    const msg = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { id: true } });
    if (!msg) throw new AppError(404, 'Message not found', 'NOT_FOUND');

    const existing = await prisma.chatReaction.findUnique({
      where: {
        messageId_userId_emoji: {
          messageId,
          userId: req.user!.id,
          emoji: parsed.emoji,
        },
      },
    });

    let action: 'added' | 'removed' = 'added';
    if (existing) {
      await prisma.chatReaction.delete({ where: { id: existing.id } });
      action = 'removed';
    } else {
      await prisma.chatReaction.create({
        data: { messageId, userId: req.user!.id, emoji: parsed.emoji },
      });
    }

    const all = await prisma.chatReaction.findMany({ where: { messageId }, select: { emoji: true } });
    const counts: Record<string, number> = {};
    for (const r of all) counts[r.emoji] = (counts[r.emoji] || 0) + 1;

    wsHub.broadcast(matchId, {
      type: 'chat_reaction',
      matchId,
      messageId,
      emoji: parsed.emoji,
      counts,
      userId: req.user!.id,
      action,
    });
    invalidateChatCache(matchId);

    res.json({ ok: true, action, counts });
  })
);

// Report message to admin
chatRouter.post(
  '/matches/:id/chat/:messageId/report',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const messageId = String(req.params.messageId);
    const parsed = z.object({ reason: z.string().trim().min(2).max(200).default('Inappropriate message') }).parse(req.body ?? {});

    const msg = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { id: true } });
    if (!msg) throw new AppError(404, 'Message not found', 'NOT_FOUND');

    const report = await prisma.chatReport.create({
      data: { matchId, messageId, reporterId: req.user!.id, reason: parsed.reason },
    });
    res.status(201).json({ ok: true, reportId: report.id });
  })
);

// --- Polls inside chat ---

function serializePoll(
  poll: { id: string; matchId: string; question: string; optionsJson: string; createdByName: string; isSystem: boolean; closesAt: Date; status: string; createdAt: Date },
  votes: Array<{ optionIndex: number; userId: string }>
) {
  const options: string[] = JSON.parse(poll.optionsJson);
  const counts = options.map(() => 0);
  for (const v of votes) {
    if (v.optionIndex >= 0 && v.optionIndex < counts.length) counts[v.optionIndex] += 1;
  }
  const isClosed = poll.status === 'closed' || poll.closesAt.getTime() <= Date.now();
  return {
    id: poll.id,
    matchId: poll.matchId,
    question: poll.question,
    options,
    counts,
    totalVotes: votes.length,
    createdByName: poll.createdByName,
    isSystem: poll.isSystem,
    closesAt: poll.closesAt.toISOString(),
    status: isClosed ? 'closed' : 'open',
    createdAt: poll.createdAt.toISOString(),
  };
}

chatRouter.get(
  '/matches/:id/polls/active',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const polls = await prisma.poll.findMany({
      where: { matchId },
      include: { votes: { select: { optionIndex: true, userId: true } } },
      orderBy: { createdAt: 'desc' },
      take: 3,
    });
    res.json({ polls: polls.map((p) => serializePoll(p, p.votes)) });
  })
);

chatRouter.post(
  '/matches/:id/polls',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const parsed = z
      .object({
        question: z.string().trim().min(5).max(160),
        options: z.array(z.string().trim().min(1).max(60)).min(2).max(4),
        durationMinutes: z.coerce.number().int().min(1).max(60).optional().default(5),
      })
      .parse(req.body);

    const isStaff = ['moderator', 'admin', 'super_admin'].includes(req.user!.role);
    if (!isStaff) {
      const last = lastPollByUser.get(req.user!.id) || 0;
      if (Date.now() - last < 5 * 60_000) {
        throw new AppError(429, 'Fans can create 1 poll every 5 minutes.', 'POLL_RATE_LIMITED');
      }
    }

    // Moderate poll question and every option!
    for (const text of [parsed.question, ...parsed.options]) {
      const mod = await moderateMessageDetailed(text, req.user!.id);
      if (!mod.allowed) {
        throw new AppError(422, mod.reason || 'Poll text blocked by moderation.', 'MODERATION_BLOCKED');
      }
    }

    lastPollByUser.set(req.user!.id, Date.now());
    const closesAt = new Date(Date.now() + parsed.durationMinutes * 60_000);
    const created = await prisma.poll.create({
      data: {
        matchId,
        question: parsed.question,
        optionsJson: JSON.stringify(parsed.options),
        createdById: req.user!.id,
        createdByName: req.user!.name,
        isSystem: false,
        closesAt,
        status: 'open',
      },
    });

    const formatted = serializePoll(created, []);
    wsHub.broadcast(matchId, { type: 'poll', matchId, poll: formatted });
    res.status(201).json(formatted);
  })
);

// Vote on poll: strictly 1 vote per user (re-voting updates user's existing vote via upsert)
chatRouter.post(
  '/matches/:id/polls/:pollId/vote',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const pollId = String(req.params.pollId);
    const parsed = z.object({ optionIndex: z.coerce.number().int().min(0).max(3) }).parse(req.body);

    const poll = await prisma.poll.findUnique({ where: { id: pollId } });
    if (!poll || poll.matchId !== matchId) throw new AppError(404, 'Poll not found', 'NOT_FOUND');

    const options = JSON.parse(poll.optionsJson) as string[];
    if (parsed.optionIndex >= options.length) {
      throw new AppError(400, 'Invalid poll option index', 'INVALID_OPTION');
    }
    if (poll.status === 'closed' || poll.closesAt.getTime() <= Date.now()) {
      throw new AppError(422, 'This poll is closed.', 'POLL_CLOSED');
    }

    await prisma.pollVote.upsert({
      where: { pollId_userId: { pollId, userId: req.user!.id } },
      update: { optionIndex: parsed.optionIndex },
      create: { pollId, userId: req.user!.id, optionIndex: parsed.optionIndex },
    });

    const votes = await prisma.pollVote.findMany({ where: { pollId }, select: { optionIndex: true, userId: true } });
    const formatted = serializePoll(poll, votes);

    wsHub.broadcast(matchId, {
      type: 'poll_result',
      matchId,
      pollId,
      counts: formatted.counts,
      totalVotes: formatted.totalVotes,
      status: formatted.status,
    });

    res.json(formatted);
  })
);
