import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { requireAdmin, requireAuth, requireModerator } from '../../middleware/auth.js';
import { AppError, asyncHandler } from '../../middleware/errorHandler.js';
import { recordAudit } from '../../services/audit.js';
import { getSetting, setSetting } from '../../services/settings.js';
import { wsHub } from '../../services/wsHub.js';
import { getAiCallsLastMinute } from '../../services/ai.js';

export const adminAnalyticsRouter = Router();

function resolveDateRange(query: Record<string, unknown>): { start: Date; end: Date; label: string } {
  const range = String(query.range || 'today');
  const now = new Date();
  const end = query.to ? new Date(String(query.to)) : now;
  const safeEnd = Number.isNaN(end.getTime()) ? now : end;

  if (range === 'custom' && query.from) {
    const start = new Date(String(query.from));
    if (!Number.isNaN(start.getTime())) {
      return { start, end: safeEnd, label: 'custom' };
    }
  }
  if (range === '7d') {
    return { start: new Date(now.getTime() - 7 * 24 * 60 * 60_000), end: safeEnd, label: '7d' };
  }
  if (range === '30d') {
    return { start: new Date(now.getTime() - 30 * 24 * 60 * 60_000), end: safeEnd, label: '30d' };
  }
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  return { start: startOfDay, end: safeEnd, label: 'today' };
}

function bucketByMinute(dates: Date[], minutesBack = 60): Array<{ label: string; count: number }> {
  const now = Date.now();
  const buckets = new Map<string, number>();
  for (let i = minutesBack - 1; i >= 0; i--) {
    const d = new Date(now - i * 60_000);
    const key = d.toISOString().slice(11, 16); // HH:MM
    buckets.set(key, 0);
  }
  const cutoff = now - minutesBack * 60_000;
  for (const d of dates) {
    if (d.getTime() < cutoff) continue;
    const key = d.toISOString().slice(11, 16);
    if (buckets.has(key)) buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  return Array.from(buckets.entries()).map(([label, count]) => ({ label, count }));
}

async function computeAnalytics(query: Record<string, unknown>) {
  const { start, end, label } = resolveDateRange(query);
  const last60m = new Date(Date.now() - 60 * 60_000);
  const last14d = new Date(Date.now() - 14 * 24 * 60 * 60_000);

  const [
    ballsLast60,
    rangeBalls,
    chatLast60,
    rangeChats,
    rangePreds,
    usersLast14,
    askLogs,
    modQueueCount,
    totalUsers,
    aiSettings,
  ] = await Promise.all([
    prisma.ball.findMany({
      where: { timestamp: { gte: last60m } },
      select: { timestamp: true },
    }),
    prisma.ball.findMany({
      where: { timestamp: { gte: start, lte: end } },
      select: { commentarySource: true, aiLatencyMs: true },
    }),
    prisma.chatMessage.findMany({
      where: { createdAt: { gte: last60m } },
      select: { createdAt: true },
    }),
    prisma.chatMessage.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: { userName: true, moderationStatus: true, createdAt: true },
    }),
    prisma.prediction.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: { over: true, bucket: true, status: true, pointsAwarded: true },
    }),
    prisma.user.findMany({
      where: { createdAt: { gte: last14d } },
      select: { createdAt: true },
    }),
    prisma.askLog.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: { refused: true, source: true, latencyMs: true },
    }),
    prisma.moderationQueueItem.count({
      where: { createdAt: { gte: start, lte: end }, status: 'rejected' },
    }),
    prisma.user.count(),
    getSetting('ai_settings'),
  ]);

  // Predictions per over
  const overCounts = new Map<number, number>();
  const bucketCounts: Record<string, number> = { '0-5': 0, '6-10': 0, '11+': 0 };
  const pointsDist: Record<string, number> = { '0': 0, '3': 0, '10': 0, other: 0 };
  let scoredCount = 0;
  let exactCount = 0;
  let adjacentCount = 0;

  for (const p of rangePreds) {
    overCounts.set(p.over, (overCounts.get(p.over) || 0) + 1);
    if (bucketCounts[p.bucket] !== undefined) bucketCounts[p.bucket] += 1;
    if (p.status === 'scored') {
      scoredCount += 1;
      if (p.pointsAwarded === 10) {
        exactCount += 1;
        pointsDist['10'] += 1;
      } else if (p.pointsAwarded === 3) {
        adjacentCount += 1;
        pointsDist['3'] += 1;
      } else if (p.pointsAwarded === 0) {
        pointsDist['0'] += 1;
      } else {
        pointsDist.other += 1;
      }
    }
  }

  const mostPickedBucket =
    Object.entries(bucketCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  // New users per day (last 14 days)
  const dayBuckets = new Map<string, number>();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 24 * 60 * 60_000);
    dayBuckets.set(d.toISOString().slice(0, 10), 0);
  }
  for (const u of usersLast14) {
    const key = u.createdAt.toISOString().slice(0, 10);
    if (dayBuckets.has(key)) dayBuckets.set(key, (dayBuckets.get(key) || 0) + 1);
  }

  // Chat health
  const chatPerMin = bucketByMinute(chatLast60.map((c) => c.createdAt), 60);
  const peakChatPerMin = chatPerMin.reduce((m, b) => Math.max(m, b.count), 0);
  const chatterCounts = new Map<string, number>();
  for (const c of rangeChats) {
    chatterCounts.set(c.userName, (chatterCounts.get(c.userName) || 0) + 1);
  }
  const topChatters = Array.from(chatterCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));

  const totalChatAndRejected = rangeChats.length + modQueueCount;
  const blockedPct =
    totalChatAndRejected > 0 ? Math.round((modQueueCount / totalChatAndRejected) * 1000) / 10 : 0;

  // AI usage
  const aiCommentary = rangeBalls.filter((b) => b.commentarySource === 'ai');
  const templateCommentaryCount = rangeBalls.length - aiCommentary.length;
  const askRefusedCount = askLogs.filter((a) => a.refused).length;
  const aiLatencies = [
    ...aiCommentary.map((b) => b.aiLatencyMs).filter((x): x is number => typeof x === 'number'),
    ...askLogs.map((a) => a.latencyMs).filter((x): x is number => typeof x === 'number' && x > 0),
  ];
  const avgAiLatencyMs =
    aiLatencies.length > 0
      ? Math.round(aiLatencies.reduce((a, b) => a + b, 0) / aiLatencies.length)
      : null;

  return {
    range: { label, from: start.toISOString(), to: end.toISOString() },
    totals: {
      ballsInRange: rangeBalls.length,
      chatInRange: rangeChats.length,
      predictionsInRange: rangePreds.length,
      usersTotal: totalUsers,
      onlineClientsNow: wsHub.getClientCount(),
    },
    charts: {
      ballsPerMinute: bucketByMinute(ballsLast60.map((b) => b.timestamp), 60),
      chatPerMinute: chatPerMin,
      predictionsPerOver: Array.from(overCounts.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([over, count]) => ({ label: `Ov ${over}`, count })),
      newUsersPerDay: Array.from(dayBuckets.entries()).map(([label, count]) => ({ label, count })),
      onlineFansNow: wsHub.getClientCount(),
    },
    predictions: {
      total: rangePreds.length,
      scored: scoredCount,
      exactPct: scoredCount > 0 ? Math.round((exactCount / scoredCount) * 1000) / 10 : 0,
      adjacentPct: scoredCount > 0 ? Math.round((adjacentCount / scoredCount) * 1000) / 10 : 0,
      mostPickedBucket: rangePreds.length > 0 ? mostPickedBucket : null,
      pointsDistribution: pointsDist,
      bucketCounts,
    },
    chatHealth: {
      totalMessages: rangeChats.length,
      blockedCount: modQueueCount,
      blockedPct,
      peakPerMinute: peakChatPerMin,
      topChatters,
    },
    aiUsage: {
      aiCommentaryCount: aiCommentary.length,
      templateCommentaryCount,
      askQuestionsCount: askLogs.length,
      askRefusedCount,
      askRefusedPct:
        askLogs.length > 0 ? Math.round((askRefusedCount / askLogs.length) * 1000) / 10 : 0,
      avgAiLatencyMs,
      estimatedCallsInRange: aiCommentary.length + askLogs.filter((a) => a.source === 'ai').length,
      callsLastMinute: getAiCallsLastMinute(),
      maxCallsPerMinute: aiSettings.maxCallsPerMinute,
    },
  };
}

adminAnalyticsRouter.get(
  '/analytics',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await computeAnalytics(req.query as Record<string, unknown>);
    res.json(data);
  })
);

adminAnalyticsRouter.get(
  '/analytics/export',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await computeAnalytics(req.query as Record<string, unknown>);
    const rows = [
      ['metric', 'value'],
      ['range', data.range.label],
      ['from', data.range.from],
      ['to', data.range.to],
      ['balls_in_range', data.totals.ballsInRange],
      ['chat_in_range', data.totals.chatInRange],
      ['predictions_in_range', data.totals.predictionsInRange],
      ['users_total', data.totals.usersTotal],
      ['online_clients_now', data.totals.onlineClientsNow],
      ['prediction_exact_pct', data.predictions.exactPct],
      ['prediction_adjacent_pct', data.predictions.adjacentPct],
      ['prediction_most_picked', data.predictions.mostPickedBucket ?? ''],
      ['chat_blocked_pct', data.chatHealth.blockedPct],
      ['chat_peak_per_min', data.chatHealth.peakPerMinute],
      ['ai_commentary_count', data.aiUsage.aiCommentaryCount],
      ['template_commentary_count', data.aiUsage.templateCommentaryCount],
      ['ask_questions_count', data.aiUsage.askQuestionsCount],
      ['ask_refused_pct', data.aiUsage.askRefusedPct],
      ['ai_avg_latency_ms', data.aiUsage.avgAiLatencyMs ?? ''],
    ];
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="krikbuzz-analytics.csv"');
    res.send(csv);
  })
);

// Announcements (Moderator + Admin + Super Admin)
const announcementSchema = z.object({
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(500),
  type: z.enum(['info', 'warning', 'success']).optional().default('info'),
  expiryMinutes: z.coerce.number().int().min(1).max(1440).optional().default(30),
  scheduledFor: z.string().optional().nullable(),
});

adminAnalyticsRouter.get(
  '/announcements',
  requireAuth,
  requireModerator,
  asyncHandler(async (_req, res) => {
    const list = await prisma.announcement.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ announcements: list });
  })
);

adminAnalyticsRouter.post(
  '/announcements',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const parsed = announcementSchema.parse(req.body);
    const now = new Date();
    const scheduledDate = parsed.scheduledFor ? new Date(parsed.scheduledFor) : null;
    const isFuture = scheduledDate && !Number.isNaN(scheduledDate.getTime()) && scheduledDate.getTime() > now.getTime();

    const expiresAt = new Date(
      (isFuture ? scheduledDate.getTime() : now.getTime()) + parsed.expiryMinutes * 60_000
    );

    const created = await prisma.announcement.create({
      data: {
        title: parsed.title,
        message: parsed.message,
        type: parsed.type,
        expiryMinutes: parsed.expiryMinutes,
        expiresAt,
        scheduledFor: isFuture ? scheduledDate : null,
        sentAt: isFuture ? null : now,
        status: isFuture ? 'scheduled' : 'sent',
        clientCount: 0,
        createdById: req.user!.id,
        createdByEmail: req.user!.email,
      },
    });

    let clientCount = 0;
    if (!isFuture) {
      clientCount = wsHub.broadcastAll({
        type: 'announcement',
        id: created.id,
        title: created.title,
        message: created.message,
        level: parsed.type,
        expiresAt: created.expiresAt.toISOString(),
      });
      await prisma.announcement.update({
        where: { id: created.id },
        data: { clientCount },
      });
    }

    await recordAudit({
      actor: req.user!,
      action: isFuture ? 'announcement.schedule' : 'announcement.broadcast',
      target: created.id,
      newValue: { title: created.title, type: created.type, scheduledFor: created.scheduledFor, clientCount },
    });

    res.status(201).json({ ...created, clientCount });
  })
);

adminAnalyticsRouter.delete(
  '/announcements/:id',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const existing = await prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, 'Announcement not found', 'NOT_FOUND');

    const updated = await prisma.announcement.update({
      where: { id },
      data: { status: 'cancelled', expiresAt: new Date() },
    });

    await recordAudit({
      actor: req.user!,
      action: 'announcement.cancel',
      target: id,
      oldValue: { status: existing.status },
      newValue: { status: 'cancelled' },
    });

    res.json(updated);
  })
);

// Maintenance mode toggle (Admin+)
const maintenanceSchema = z.object({
  enabled: z.boolean(),
  message: z.string().trim().min(1).max(300).optional(),
});

adminAnalyticsRouter.get(
  '/maintenance',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getSetting('maintenance'));
  })
);

adminAnalyticsRouter.patch(
  '/maintenance',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = maintenanceSchema.parse(req.body);
    const { oldValue, newValue } = await setSetting('maintenance', parsed);

    wsHub.broadcastAll({
      type: 'maintenance',
      enabled: newValue.enabled,
      message: newValue.message,
    });

    await recordAudit({
      actor: req.user!,
      action: 'maintenance.update',
      target: 'setting:maintenance',
      oldValue,
      newValue,
    });

    res.json(newValue);
  })
);

// Audit log viewer (Admin+)
adminAnalyticsRouter.get(
  '/audit',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit || 100)));
    const logs = await prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    res.json({ logs });
  })
);
