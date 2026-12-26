import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { requireAdmin, requireAuth, requireModerator } from '../../middleware/auth.js';
import { AppError, asyncHandler } from '../../middleware/errorHandler.js';
import { recordAudit } from '../../services/audit.js';
import { getSetting, setSetting } from '../../services/settings.js';
import { getLeaderboard } from '../../services/predictions.js';
import {
  callGroundedLlmDetailed,
  DEFAULT_ASK_PROMPT,
  DEFAULT_COMMENTARY_PROMPT,
  getActivePrompt,
  invalidatePromptCache,
} from '../../services/ai.js';
import { wsHub } from '../../services/wsHub.js';
import { matchSimulator } from '../../services/simulator.js';
import { env } from '../../config/env.js';

export const adminPredictionsAiSystemRouter = Router();

// --- Phase E: Predictions Pro & Leaderboard Archive (Admin+) ---

adminPredictionsAiSystemRouter.get(
  '/predictions/settings',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getSetting('prediction_settings'));
  })
);

adminPredictionsAiSystemRouter.patch(
  '/predictions/settings',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        exactPoints: z.coerce.number().int().min(1).max(100).optional(),
        adjacentPoints: z.coerce.number().int().min(0).max(50).optional(),
      })
      .parse(req.body);

    const { oldValue, newValue } = await setSetting('prediction_settings', parsed);
    await recordAudit({
      actor: req.user!,
      action: 'predictions.settings_update',
      target: 'setting:prediction_settings',
      oldValue,
      newValue,
    });
    res.json(newValue);
  })
);

adminPredictionsAiSystemRouter.get(
  '/predictions/fraud',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const preds = await prisma.prediction.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: { ipAddress: true, userId: true, user: { select: { email: true, name: true } } },
    });

    const byIp = new Map<string, { ip: string; count: number; users: Set<string> }>();
    for (const p of preds) {
      if (!p.ipAddress) continue;
      const entry = byIp.get(p.ipAddress) || { ip: p.ipAddress, count: 0, users: new Set() };
      entry.count += 1;
      entry.users.add(p.user.email);
      byIp.set(p.ipAddress, entry);
    }

    const suspiciousIps = Array.from(byIp.values())
      .filter((x) => x.users.size >= 2 || x.count >= 50)
      .map((x) => ({ ip: x.ip, predictionCount: x.count, uniqueUsers: Array.from(x.users) }));

    const flags = await prisma.suspiciousFlag.findMany({
      where: { reason: { contains: 'prediction' }, cleared: false },
      include: { user: { select: { name: true, email: true } } },
      take: 50,
    });

    res.json({ suspiciousIps, lateAttemptFlags: flags });
  })
);

adminPredictionsAiSystemRouter.get(
  '/predictions/export',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const format = String(req.query.format || 'csv');
    const matchId = String(req.query.matchId || 'demo');
    const preds = await prisma.prediction.findMany({
      where: { matchId },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { name: true, email: true } } },
      take: 1000,
    });

    if (format === 'json') {
      res.setHeader('Content-Disposition', 'attachment; filename="krikbuzz-predictions.json"');
      res.json(preds);
      return;
    }

    const header = 'id,user,email,cycle,innings,over,bucket,status,actualRuns,pointsAwarded,createdAt';
    const lines = preds.map((p) =>
      [
        p.id,
        p.user.name,
        p.user.email,
        p.matchCycle,
        p.innings,
        p.over,
        p.bucket,
        p.status,
        p.actualRuns ?? '',
        p.pointsAwarded,
        p.createdAt.toISOString(),
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="krikbuzz-predictions.csv"');
    res.send([header, ...lines].join('\n'));
  })
);

adminPredictionsAiSystemRouter.post(
  '/leaderboard/archive',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        matchId: z.string().default('demo'),
        name: z.string().trim().min(2).max(80),
      })
      .parse(req.body);

    const match = await prisma.match.findUnique({ where: { id: parsed.matchId } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');

    const entries = await getLeaderboard(parsed.matchId);
    const snapshot = await prisma.leaderboardSnapshot.create({
      data: {
        matchId: parsed.matchId,
        name: parsed.name,
        fromCycle: match.currentCycle,
        entriesJson: JSON.stringify(entries),
        createdByEmail: req.user!.email,
      },
    });

    // Archive existing scored/pending predictions WITHOUT deleting history!
    await prisma.prediction.updateMany({
      where: { matchId: parsed.matchId, isArchived: false },
      data: { isArchived: true, snapshotId: snapshot.id },
    });

    await setSetting('prediction_settings', { activeFromCycle: match.currentCycle });

    wsHub.broadcast(parsed.matchId, {
      type: 'leaderboard',
      matchId: parsed.matchId,
      leaderboard: [],
    });

    await recordAudit({
      actor: req.user!,
      action: 'leaderboard.archive',
      target: parsed.matchId,
      newValue: { snapshotId: snapshot.id, name: parsed.name, archivedUsers: entries.length },
    });

    res.status(201).json({ snapshot, entries });
  })
);

adminPredictionsAiSystemRouter.get(
  '/leaderboard/snapshots',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const matchId = String(req.query.matchId || 'demo');
    const snapshots = await prisma.leaderboardSnapshot.findMany({
      where: { matchId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json({
      snapshots: snapshots.map((s) => ({
        id: s.id,
        name: s.name,
        fromCycle: s.fromCycle,
        createdByEmail: s.createdByEmail,
        createdAt: s.createdAt,
        entries: (() => {
          try {
            return JSON.parse(s.entriesJson);
          } catch {
            return [];
          }
        })(),
      })),
    });
  })
);

// --- Phase F: AI Control Centre (Admin+) ---

adminPredictionsAiSystemRouter.get(
  '/ai/settings',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const settings = await getSetting('ai_settings');
    res.json({
      ...settings,
      apiKeyConfigured: Boolean(env.aiApiKey), // NEVER return the key itself!
    });
  })
);

adminPredictionsAiSystemRouter.patch(
  '/ai/settings',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        provider: z.enum(['gemini', 'groq']).optional(),
        model: z.string().trim().min(2).max(80).optional(),
        timeoutMs: z.coerce.number().int().min(500).max(15000).optional(),
        maxCallsPerMinute: z.coerce.number().int().min(1).max(300).optional(),
        language: z.enum(['english', 'hinglish', 'hindi']).optional(),
      })
      .parse(req.body);

    const { oldValue, newValue } = await setSetting('ai_settings', parsed);
    await recordAudit({
      actor: req.user!,
      action: 'ai.settings_update',
      target: 'setting:ai_settings',
      oldValue,
      newValue,
    });
    res.json({ ...newValue, apiKeyConfigured: Boolean(env.aiApiKey) });
  })
);

adminPredictionsAiSystemRouter.get(
  '/ai/prompts',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const [activeCommentary, activeAsk, history] = await Promise.all([
      getActivePrompt('commentary'),
      getActivePrompt('ask'),
      prisma.promptVersion.findMany({ orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    res.json({
      commentary: activeCommentary,
      ask: activeAsk,
      defaults: { commentary: DEFAULT_COMMENTARY_PROMPT, ask: DEFAULT_ASK_PROMPT },
      history,
    });
  })
);

adminPredictionsAiSystemRouter.patch(
  '/ai/prompts',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        kind: z.enum(['commentary', 'ask']),
        prompt: z.string().trim().min(15).max(2000),
      })
      .parse(req.body);

    const latest = await prisma.promptVersion.findFirst({
      where: { kind: parsed.kind },
      orderBy: { version: 'desc' },
    });
    const nextVersion = (latest?.version || 0) + 1;

    const created = await prisma.promptVersion.create({
      data: {
        kind: parsed.kind,
        version: nextVersion,
        prompt: parsed.prompt,
        createdByEmail: req.user!.email,
      },
    });
    invalidatePromptCache(parsed.kind);

    await recordAudit({
      actor: req.user!,
      action: 'ai.prompt_update',
      target: `prompt:${parsed.kind}`,
      oldValue: latest ? { version: latest.version } : { version: 0 },
      newValue: { version: nextVersion },
    });

    res.status(201).json(created);
  })
);

adminPredictionsAiSystemRouter.post(
  '/ai/prompts/rollback',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z.object({ versionId: z.string() }).parse(req.body);
    const oldVer = await prisma.promptVersion.findUnique({ where: { id: parsed.versionId } });
    if (!oldVer) throw new AppError(404, 'Prompt version not found', 'NOT_FOUND');

    const latest = await prisma.promptVersion.findFirst({
      where: { kind: oldVer.kind },
      orderBy: { version: 'desc' },
    });
    const created = await prisma.promptVersion.create({
      data: {
        kind: oldVer.kind,
        version: (latest?.version || 0) + 1,
        prompt: oldVer.prompt,
        createdByEmail: req.user!.email,
      },
    });
    invalidatePromptCache(oldVer.kind as 'commentary' | 'ask');

    await recordAudit({
      actor: req.user!,
      action: 'ai.prompt_rollback',
      target: `prompt:${oldVer.kind}`,
      oldValue: { rolledBackFrom: latest?.version },
      newValue: { restoredFromVersion: oldVer.version, newVersion: created.version },
    });

    res.status(201).json(created);
  })
);

adminPredictionsAiSystemRouter.post(
  '/ai/preview',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        kind: z.enum(['commentary', 'ask']),
        prompt: z.string().trim().min(10).max(2000),
        sampleInput: z.string().trim().min(2).max(500),
      })
      .parse(req.body);

    const llmRes = await callGroundedLlmDetailed({
      systemPrompt: parsed.prompt,
      userPrompt: parsed.sampleInput,
      maxTokens: 90,
    });

    res.json({
      output:
        llmRes.text ||
        (env.aiApiKey
          ? '[AI timeout/fallback triggered — template response would be used.]'
          : '[No AI_API_KEY configured — deterministic template response would be used.]'),
      source: llmRes.text ? 'ai' : 'template',
      latencyMs: llmRes.latencyMs,
    });
  })
);

adminPredictionsAiSystemRouter.get(
  '/ai/quality',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const logs = await prisma.aiQualityLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const recentBalls = await prisma.ball.findMany({
      orderBy: { seq: 'desc' },
      take: 10,
      select: { seq: true, batsman: true, bowler: true, runs: true, wicket: true, commentary: true, commentarySource: true, aiLatencyMs: true },
    });
    res.json({ logs, samples: recentBalls });
  })
);

adminPredictionsAiSystemRouter.post(
  '/ai/quality',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        kind: z.enum(['commentary', 'ask']),
        inputSummary: z.string().trim().min(1).max(200),
        outputText: z.string().trim().min(1).max(500),
        rating: z.enum(['up', 'down']),
        source: z.enum(['ai', 'template']).optional().default('ai'),
        latencyMs: z.coerce.number().int().optional().nullable(),
      })
      .parse(req.body);

    const created = await prisma.aiQualityLog.create({
      data: {
        ...parsed,
        latencyMs: parsed.latencyMs ?? null,
        ratedByEmail: req.user!.email,
      },
    });
    res.status(201).json(created);
  })
);

// --- Phase G: System, Backup/Restore, Retention, Errors, Feature Flags, Alerts, Global Search ---

adminPredictionsAiSystemRouter.get(
  '/system',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const [balls, users, messages, predictions, auditLogs, errors] = await Promise.all([
      prisma.ball.count(),
      prisma.user.count(),
      prisma.chatMessage.count(),
      prisma.prediction.count(),
      prisma.auditLog.count(),
      prisma.errorLog.count(),
    ]);

    const mem = process.memoryUsage();
    const sim = matchSimulator.getStatus('demo');

    res.json({
      uptimeSeconds: Math.floor(process.uptime()),
      nodeVersion: process.version,
      memoryMb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
        heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
      },
      wsConnectionsNow: wsHub.getClientCount(),
      simulator: sim,
      aiMode: env.aiApiKey ? `${env.aiProvider} (enabled)` : 'template fallback',
      counts: { balls, users, messages, predictions, auditLogs, errors },
      health: { status: 'ok', database: 'connected' },
    });
  })
);

async function buildBackupPayload() {
  const [users, matches, balls, predictions, chatMessages, settings, teams, announcements, snapshots] =
    await Promise.all([
      prisma.user.findMany({
        select: { id: true, email: true, name: true, role: true, isBanned: true, banReason: true, tokenVersion: true, createdAt: true },
      }),
      prisma.match.findMany(),
      prisma.ball.findMany({ orderBy: { seq: 'asc' } }),
      prisma.prediction.findMany(),
      prisma.chatMessage.findMany(),
      prisma.appSetting.findMany(),
      prisma.teamConfig.findMany(),
      prisma.announcement.findMany(),
      prisma.leaderboardSnapshot.findMany(),
    ]);

  return {
    format: 'krikbuzz-backup-v1',
    exportedAt: new Date().toISOString(),
    data: { users, matches, balls, predictions, chatMessages, settings, teams, announcements, snapshots },
  };
}

adminPredictionsAiSystemRouter.get(
  '/backup',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const payload = await buildBackupPayload();
    await recordAudit({
      actor: req.user!,
      action: 'system.backup_download',
      target: 'database',
      newValue: {
        balls: payload.data.balls.length,
        users: payload.data.users.length,
        predictions: payload.data.predictions.length,
      },
    });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="krikbuzz-backup-${Date.now()}.json"`);
    res.send(JSON.stringify(payload));
  })
);

adminPredictionsAiSystemRouter.post(
  '/restore',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body as { format?: string; data?: Record<string, unknown> };
    if (!body || body.format !== 'krikbuzz-backup-v1' || !body.data || !Array.isArray(body.data.settings)) {
      throw new AppError(400, 'Invalid backup file format. Expected krikbuzz-backup-v1 JSON.', 'INVALID_BACKUP');
    }

    // Create automatic pre-restore backup snapshot stored in audit metadata count
    const preBackup = await buildBackupPayload();

    // Safely restore settings and teams without wiping live accounts/passwords
    const settingsArr = body.data.settings as Array<{ key: string; value: string }>;
    let restoredSettings = 0;
    for (const s of settingsArr) {
      if (!s.key || typeof s.value !== 'string') continue;
      await prisma.appSetting.upsert({
        where: { key: s.key },
        update: { value: s.value },
        create: { key: s.key, value: s.value },
      });
      restoredSettings += 1;
    }

    let restoredTeams = 0;
    if (Array.isArray(body.data.teams)) {
      for (const t of body.data.teams as Array<{ name: string; shortName: string; color: string; playersJson: string; isDefault?: boolean }>) {
        if (!t.name || !t.shortName || !t.playersJson) continue;
        await prisma.teamConfig.upsert({
          where: { name: t.name },
          update: { shortName: t.shortName, color: t.color || '#10b981', playersJson: t.playersJson },
          create: { name: t.name, shortName: t.shortName, color: t.color || '#10b981', playersJson: t.playersJson, isDefault: Boolean(t.isDefault) },
        });
        restoredTeams += 1;
      }
    }

    await recordAudit({
      actor: req.user!,
      action: 'system.restore',
      target: 'database',
      oldValue: { preRestoreSettings: preBackup.data.settings.length, preRestoreTeams: preBackup.data.teams.length },
      newValue: { restoredSettings, restoredTeams },
    });

    res.json({ ok: true, restoredSettings, restoredTeams });
  })
);

adminPredictionsAiSystemRouter.get(
  '/retention',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getSetting('retention_settings'));
  })
);

adminPredictionsAiSystemRouter.patch(
  '/retention',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        chatArchiveDays: z.coerce.number().int().min(1).max(3650).optional(),
        askArchiveDays: z.coerce.number().int().min(1).max(3650).optional(),
      })
      .parse(req.body);
    const { oldValue, newValue } = await setSetting('retention_settings', parsed);
    await recordAudit({
      actor: req.user!,
      action: 'system.retention_update',
      target: 'setting:retention_settings',
      oldValue,
      newValue,
    });
    res.json(newValue);
  })
);

adminPredictionsAiSystemRouter.get(
  '/errors',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const errors = await prisma.errorLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ errors });
  })
);

adminPredictionsAiSystemRouter.delete(
  '/errors',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const deleted = await prisma.errorLog.deleteMany({});
    await recordAudit({
      actor: req.user!,
      action: 'system.errors_clear',
      target: 'error_logs',
      oldValue: { count: deleted.count },
    });
    res.json({ ok: true, cleared: deleted.count });
  })
);

adminPredictionsAiSystemRouter.get(
  '/feature-flags',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getSetting('feature_flags'));
  })
);

adminPredictionsAiSystemRouter.patch(
  '/feature-flags',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        voiceAsk: z.boolean().optional(),
        pwaBanner: z.boolean().optional(),
        inningsSummary: z.boolean().optional(),
        announcements: z.boolean().optional(),
        chat: z.boolean().optional(),
        predictions: z.boolean().optional(),
      })
      .parse(req.body);

    const { oldValue, newValue } = await setSetting('feature_flags', parsed);
    wsHub.broadcastAll({
      type: 'feature_flags',
      flags: newValue as unknown as Record<string, boolean>,
    });

    await recordAudit({
      actor: req.user!,
      action: 'system.feature_flags_update',
      target: 'setting:feature_flags',
      oldValue,
      newValue,
    });

    res.json(newValue);
  })
);

adminPredictionsAiSystemRouter.get(
  '/alerts',
  requireAuth,
  requireModerator,
  asyncHandler(async (_req, res) => {
    const alerts = await prisma.adminAlert.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ alerts, unreadCount: alerts.filter((a) => !a.isRead).length });
  })
);

adminPredictionsAiSystemRouter.patch(
  '/alerts/:id/read',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const updated = await prisma.adminAlert.update({
      where: { id },
      data: { isRead: true },
    });
    res.json(updated);
  })
);

adminPredictionsAiSystemRouter.get(
  '/search',
  requireAuth,
  requireModerator,
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      res.json({ users: [], balls: [], messages: [], auditLogs: [] });
      return;
    }
    const numQ = Number(q);
    const isAdmin = ['admin', 'super_admin'].includes(req.user!.role);

    const [users, balls, messages, auditLogs] = await Promise.all([
      isAdmin
        ? prisma.user.findMany({
            where: {
              OR: [{ name: { contains: q } }, { email: { contains: q } }],
            },
            select: { id: true, name: true, email: true, role: true },
            take: 8,
          })
        : Promise.resolve([]),
      Number.isInteger(numQ) && numQ > 0
        ? prisma.ball.findMany({
            where: { seq: numQ },
            select: { seq: true, matchId: true, oversCompleted: true, commentary: true },
            take: 5,
          })
        : Promise.resolve([]),
      prisma.chatMessage.findMany({
        where: { text: { contains: q } },
        select: { id: true, userName: true, text: true, createdAt: true },
        take: 8,
      }),
      isAdmin
        ? prisma.auditLog.findMany({
            where: { OR: [{ action: { contains: q } }, { target: { contains: q } }] },
            select: { id: true, action: true, target: true, adminEmail: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 8,
          })
        : Promise.resolve([]),
    ]);

    res.json({ users, balls, messages, auditLogs });
  })
);
