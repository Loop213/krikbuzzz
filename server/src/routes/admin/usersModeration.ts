import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { requireAdmin, requireAuth, requireModerator } from '../../middleware/auth.js';
import { AppError, asyncHandler } from '../../middleware/errorHandler.js';
import { recordAudit } from '../../services/audit.js';
import { getSetting, setSetting } from '../../services/settings.js';
import { checkCustomRules } from '../../services/moderation.js';
import { wsHub } from '../../services/wsHub.js';

export const adminUsersModerationRouter = Router();

// --- Phase C: Advanced User Management (Admin+ only) ---

adminUsersModerationRouter.get(
  '/users',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isBanned: true,
        banReason: true,
        tokenVersion: true,
        lastLoginAt: true,
        lastLoginIp: true,
        createdAt: true,
        _count: {
          select: {
            predictions: true,
            chatMessages: true,
            suspiciousFlags: { where: { cleared: false } },
          },
        },
      },
    });

    const filtered = q
      ? users.filter(
          (u) => u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)
        )
      : users;

    res.json({ users: filtered });
  })
);

adminUsersModerationRouter.get(
  '/users/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isBanned: true,
        banReason: true,
        tokenVersion: true,
        lastLoginAt: true,
        lastLoginIp: true,
        createdAt: true,
        predictions: { orderBy: { createdAt: 'desc' }, take: 50 },
        chatMessages: { orderBy: { createdAt: 'desc' }, take: 50 },
        sessions: { orderBy: { issuedAt: 'desc' }, take: 20 },
        suspiciousFlags: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });
    if (!user) throw new AppError(404, 'User not found', 'NOT_FOUND');

    const totalPoints = user.predictions.reduce((sum, p) => sum + p.pointsAwarded, 0);
    res.json({ user: { ...user, totalPoints } });
  })
);

adminUsersModerationRouter.patch(
  '/users/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const parsed = z
      .object({
        role: z.enum(['fan', 'moderator', 'admin', 'super_admin']).optional(),
        isBanned: z.boolean().optional(),
        banReason: z.string().trim().max(200).optional().nullable(),
      })
      .parse(req.body);

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, 'User not found', 'NOT_FOUND');

    // Only super_admin can assign/modify super_admin
    if (
      (parsed.role === 'super_admin' || existing.role === 'super_admin') &&
      req.user!.role !== 'super_admin'
    ) {
      throw new AppError(403, 'Only a super_admin can modify super_admin roles.', 'FORBIDDEN');
    }

    // Protect last remaining super_admin from being demoted or banned
    if (existing.role === 'super_admin') {
      const superCount = await prisma.user.count({
        where: { role: 'super_admin', isBanned: false },
      });
      const demoting = parsed.role !== undefined && parsed.role !== 'super_admin';
      const banning = parsed.isBanned === true;
      if (superCount <= 1 && (demoting || banning)) {
        throw new AppError(
          409,
          'Cannot demote or ban the last remaining active super_admin.',
          'LAST_SUPER_ADMIN'
        );
      }
    }

    const updated = await prisma.user.update({
      where: { id },
      data: {
        ...(parsed.role !== undefined ? { role: parsed.role } : {}),
        ...(parsed.isBanned !== undefined ? { isBanned: parsed.isBanned } : {}),
        ...(parsed.banReason !== undefined ? { banReason: parsed.banReason } : {}),
        ...(parsed.isBanned ? { tokenVersion: { increment: 1 } } : {}),
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isBanned: true,
        banReason: true,
        tokenVersion: true,
      },
    });

    await recordAudit({
      actor: req.user!,
      action: 'user.update',
      target: id,
      oldValue: { role: existing.role, isBanned: existing.isBanned },
      newValue: { role: updated.role, isBanned: updated.isBanned, banReason: updated.banReason },
    });

    res.json({ user: updated });
  })
);

adminUsersModerationRouter.post(
  '/users/:id/force-logout',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, 'User not found', 'NOT_FOUND');

    const updated = await prisma.user.update({
      where: { id },
      data: { tokenVersion: { increment: 1 } },
      select: { id: true, email: true, tokenVersion: true },
    });

    await prisma.userSession.updateMany({
      where: { userId: id, revoked: false },
      data: { revoked: true },
    });

    await recordAudit({
      actor: req.user!,
      action: 'user.force_logout',
      target: id,
      oldValue: { tokenVersion: existing.tokenVersion },
      newValue: { tokenVersion: updated.tokenVersion },
    });

    res.json({ ok: true, user: updated });
  })
);

adminUsersModerationRouter.post(
  '/users/bulk',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        userIds: z.array(z.string()).min(1).max(100),
        action: z.enum(['ban', 'unban', 'export']),
        banReason: z.string().trim().max(200).optional(),
      })
      .parse(req.body);

    const targets = await prisma.user.findMany({
      where: { id: { in: parsed.userIds } },
      select: { id: true, email: true, name: true, role: true, isBanned: true, createdAt: true },
    });

    if (parsed.action === 'export') {
      const header = 'id,name,email,role,isBanned,createdAt';
      const lines = targets.map((u) =>
        [u.id, u.name, u.email, u.role, u.isBanned, u.createdAt.toISOString()]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(',')
      );
      await recordAudit({
        actor: req.user!,
        action: 'users.bulk_export',
        target: `${targets.length} users`,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="krikbuzz-users.csv"');
      res.send([header, ...lines].join('\n'));
      return;
    }

    if (parsed.action === 'ban') {
      const superAdminsInList = targets.filter((t) => t.role === 'super_admin');
      if (superAdminsInList.length > 0) {
        const activeSuperCount = await prisma.user.count({
          where: { role: 'super_admin', isBanned: false },
        });
        if (activeSuperCount <= superAdminsInList.length) {
          throw new AppError(
            409,
            'Cannot bulk ban the last remaining active super_admin.',
            'LAST_SUPER_ADMIN'
          );
        }
      }

      await prisma.user.updateMany({
        where: { id: { in: parsed.userIds } },
        data: {
          isBanned: true,
          banReason: parsed.banReason || 'Banned via bulk admin action',
          tokenVersion: { increment: 1 },
        },
      });
    } else {
      await prisma.user.updateMany({
        where: { id: { in: parsed.userIds } },
        data: { isBanned: false, banReason: null },
      });
    }

    await recordAudit({
      actor: req.user!,
      action: `users.bulk_${parsed.action}`,
      target: `${targets.length} users`,
      newValue: { userIds: parsed.userIds, reason: parsed.banReason },
    });

    res.json({ ok: true, affected: targets.length });
  })
);

adminUsersModerationRouter.get(
  '/flags',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const flags = await prisma.suspiciousFlag.findMany({
      where: { cleared: false },
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, email: true, isBanned: true } },
      },
      take: 100,
    });
    res.json({ flags });
  })
);

adminUsersModerationRouter.patch(
  '/flags/:id/clear',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const updated = await prisma.suspiciousFlag.update({
      where: { id },
      data: { cleared: true },
    });
    await recordAudit({
      actor: req.user!,
      action: 'flag.clear',
      target: id,
      newValue: { cleared: true },
    });
    res.json(updated);
  })
);

// --- Phase D: Chat Moderation Pro (Moderator + Admin + Super Admin) ---

adminUsersModerationRouter.get(
  '/moderation/settings',
  requireAuth,
  requireModerator,
  asyncHandler(async (_req, res) => {
    const [settings, slowMode] = await Promise.all([
      getSetting('moderation_settings'),
      getSetting('chat_slow_mode'),
    ]);
    res.json({ ...settings, slowModeSeconds: slowMode.seconds });
  })
);

adminUsersModerationRouter.patch(
  '/moderation/settings',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        blocklistWords: z.array(z.string().trim().min(1).max(60)).max(200).optional(),
        blockLinks: z.boolean().optional(),
        detectRepeatSpam: z.boolean().optional(),
        detectCapsSpam: z.boolean().optional(),
        maxLength: z.coerce.number().int().min(20).max(1000).optional(),
        strictness: z.enum(['strict', 'balanced', 'lenient']).optional(),
      })
      .parse(req.body);

    const { oldValue, newValue } = await setSetting('moderation_settings', parsed);
    await recordAudit({
      actor: req.user!,
      action: 'moderation.settings_update',
      target: 'setting:moderation_settings',
      oldValue,
      newValue,
    });
    res.json(newValue);
  })
);

adminUsersModerationRouter.post(
  '/moderation/test',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const parsed = z.object({ text: z.string().min(1).max(1000) }).parse(req.body);
    const settings = await getSetting('moderation_settings');
    const result = checkCustomRules(parsed.text, settings);
    res.json(result);
  })
);

adminUsersModerationRouter.get(
  '/moderation/queue',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const status = String(req.query.status || 'pending');
    const items = await prisma.moderationQueueItem.findMany({
      where: status === 'all' ? {} : { status },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ items });
  })
);

adminUsersModerationRouter.post(
  '/moderation/queue/:id/approve',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const item = await prisma.moderationQueueItem.findUnique({ where: { id } });
    if (!item) throw new AppError(404, 'Queue item not found', 'NOT_FOUND');
    if (item.status !== 'pending') {
      throw new AppError(409, 'Item already reviewed', 'ALREADY_REVIEWED');
    }

    await prisma.moderationQueueItem.update({
      where: { id },
      data: { status: 'approved', reviewedBy: req.user!.email, reviewedAt: new Date() },
    });

    const saved = await prisma.chatMessage.create({
      data: {
        matchId: item.matchId,
        userId: item.userId,
        userName: item.userName,
        text: item.text,
        moderationStatus: 'approved',
      },
    });

    wsHub.broadcast(item.matchId, {
      type: 'chat',
      id: saved.id,
      matchId: saved.matchId,
      userId: saved.userId,
      userName: saved.userName,
      text: saved.text,
      createdAt: saved.createdAt.toISOString(),
    });

    await recordAudit({
      actor: req.user!,
      action: 'moderation.approve',
      target: id,
      newValue: { text: item.text, userName: item.userName },
    });

    res.json({ ok: true, message: saved });
  })
);

adminUsersModerationRouter.post(
  '/moderation/queue/:id/reject',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const item = await prisma.moderationQueueItem.findUnique({ where: { id } });
    if (!item) throw new AppError(404, 'Queue item not found', 'NOT_FOUND');

    await prisma.moderationQueueItem.update({
      where: { id },
      data: { status: 'rejected', reviewedBy: req.user!.email, reviewedAt: new Date() },
    });

    await recordAudit({
      actor: req.user!,
      action: 'moderation.reject',
      target: id,
      newValue: { text: item.text, userName: item.userName },
    });

    res.json({ ok: true });
  })
);

adminUsersModerationRouter.patch(
  '/chat/slow-mode',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        matchId: z.string().default('demo'),
        seconds: z.coerce.number().int().min(0).max(300),
      })
      .parse(req.body);

    const { oldValue, newValue } = await setSetting('chat_slow_mode', { seconds: parsed.seconds });
    wsHub.broadcast(parsed.matchId, {
      type: 'slow_mode',
      matchId: parsed.matchId,
      seconds: newValue.seconds,
    });

    await recordAudit({
      actor: req.user!,
      action: 'chat.slow_mode',
      target: parsed.matchId,
      oldValue,
      newValue,
    });

    res.json(newValue);
  })
);

adminUsersModerationRouter.post(
  '/chat/pin',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        matchId: z.string().default('demo'),
        messageId: z.string().nullable(),
      })
      .parse(req.body);

    // Unpin previous pinned message on this match
    await prisma.chatMessage.updateMany({
      where: { matchId: parsed.matchId, isPinned: true },
      data: { isPinned: false },
    });

    let pinned: { id: string; userName: string; text: string } | null = null;
    if (parsed.messageId) {
      const updated = await prisma.chatMessage.update({
        where: { id: parsed.messageId },
        data: { isPinned: true },
        select: { id: true, userName: true, text: true },
      });
      pinned = updated;
    }

    wsHub.broadcast(parsed.matchId, {
      type: 'chat_pinned',
      matchId: parsed.matchId,
      message: pinned,
    });

    await recordAudit({
      actor: req.user!,
      action: pinned ? 'chat.pin' : 'chat.unpin',
      target: parsed.matchId,
      newValue: pinned,
    });

    res.json({ ok: true, pinned });
  })
);

adminUsersModerationRouter.get(
  '/chat/messages',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const matchId = String(req.query.matchId || 'demo');
    const messages = await prisma.chatMessage.findMany({
      where: { matchId, isArchived: false },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ messages });
  })
);

adminUsersModerationRouter.delete(
  '/chat/messages/:id',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const existing = await prisma.chatMessage.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, 'Message not found', 'NOT_FOUND');

    await prisma.chatMessage.delete({ where: { id } });
    wsHub.broadcast(existing.matchId, {
      type: 'chat_delete',
      matchId: existing.matchId,
      messageId: id,
    });
    await recordAudit({
      actor: req.user!,
      action: 'chat.delete',
      target: id,
      oldValue: { userName: existing.userName, text: existing.text },
    });
    res.json({ ok: true });
  })
);

adminUsersModerationRouter.get(
  '/chat/reports',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const status = String(req.query.status || 'open');
    const reports = await prisma.chatReport.findMany({
      where: status === 'all' ? {} : { status },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ reports });
  })
);

adminUsersModerationRouter.patch(
  '/chat/reports/:id',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const parsed = z.object({ status: z.enum(['open', 'resolved', 'dismissed']) }).parse(req.body);
    const updated = await prisma.chatReport.update({
      where: { id },
      data: { status: parsed.status },
    });
    await recordAudit({
      actor: req.user!,
      action: 'chat.report_update',
      target: id,
      newValue: { status: parsed.status },
    });
    res.json(updated);
  })
);

adminUsersModerationRouter.get(
  '/polls/history',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const matchId = req.query.matchId ? String(req.query.matchId) : undefined;
    const polls = await prisma.poll.findMany({
      where: matchId ? { matchId } : undefined,
      include: { votes: { select: { optionIndex: true } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json({
      polls: polls.map((p) => {
        const options = JSON.parse(p.optionsJson) as string[];
        const counts = options.map(() => 0);
        for (const v of p.votes) {
          if (v.optionIndex >= 0 && v.optionIndex < counts.length) counts[v.optionIndex] += 1;
        }
        return {
          id: p.id,
          matchId: p.matchId,
          question: p.question,
          options,
          counts,
          totalVotes: p.votes.length,
          createdByName: p.createdByName,
          status: p.status === 'closed' || p.closesAt.getTime() <= Date.now() ? 'closed' : 'open',
          createdAt: p.createdAt.toISOString(),
        };
      }),
    });
  })
);
