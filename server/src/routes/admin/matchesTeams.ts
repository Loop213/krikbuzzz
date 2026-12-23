import { Router } from 'express';
import WebSocket from 'ws';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { requireAdmin, requireAuth } from '../../middleware/auth.js';
import { AppError, asyncHandler } from '../../middleware/errorHandler.js';
import { recordAudit } from '../../services/audit.js';
import { DEMO_TEAM_A, DEMO_TEAM_B } from '../../db/seed.js';
import {
  DEFAULT_WEIGHTS,
  matchSimulator,
  SCENARIO_PRESETS,
  validateWeights,
} from '../../services/simulator.js';
import { wsHub } from '../../services/wsHub.js';
import { env } from '../../config/env.js';

export const adminMatchesTeamsRouter = Router();

const playerSchema = z.object({
  name: z.string().trim().min(1).max(60),
  role: z.enum(['batsman', 'bowler', 'all-rounder', 'wicket-keeper']),
  battingOrder: z.coerce.number().int().min(1).max(15),
});

const teamSchema = z.object({
  name: z.string().trim().min(2).max(60),
  shortName: z.string().trim().min(2).max(6).toUpperCase(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#10b981'),
  players: z.array(playerSchema).min(2).max(15),
});

adminMatchesTeamsRouter.get(
  '/teams',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const teams = await prisma.teamConfig.findMany({ orderBy: { createdAt: 'asc' } });
    res.json({
      teams: teams.map((t) => ({
        id: t.id,
        name: t.name,
        shortName: t.shortName,
        color: t.color,
        isDefault: t.isDefault,
        players: (() => {
          try {
            return JSON.parse(t.playersJson);
          } catch {
            return [];
          }
        })(),
        updatedAt: t.updatedAt,
      })),
    });
  })
);

adminMatchesTeamsRouter.post(
  '/teams',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = teamSchema.parse(req.body);
    const created = await prisma.teamConfig.create({
      data: {
        name: parsed.name,
        shortName: parsed.shortName,
        color: parsed.color,
        playersJson: JSON.stringify(parsed.players),
        isDefault: false,
      },
    });
    await recordAudit({
      actor: req.user!,
      action: 'team.create',
      target: created.id,
      newValue: { name: created.name, shortName: created.shortName, playerCount: parsed.players.length },
    });
    res.status(201).json({ ...created, players: parsed.players });
  })
);

adminMatchesTeamsRouter.patch(
  '/teams/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const existing = await prisma.teamConfig.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, 'Team not found', 'NOT_FOUND');

    const parsed = teamSchema.partial().parse(req.body);
    const updated = await prisma.teamConfig.update({
      where: { id },
      data: {
        ...(parsed.name ? { name: parsed.name } : {}),
        ...(parsed.shortName ? { shortName: parsed.shortName } : {}),
        ...(parsed.color ? { color: parsed.color } : {}),
        ...(parsed.players ? { playersJson: JSON.stringify(parsed.players) } : {}),
      },
    });

    // Queue update for next cycle on any match using this team (NEVER corrupts live innings!)
    const matches = await prisma.match.findMany({
      where: { OR: [{ teamA: existing.name }, { teamB: existing.name }] },
    });
    const playerNames = parsed.players
      ? [...parsed.players].sort((a, b) => a.battingOrder - b.battingOrder).map((p) => p.name)
      : undefined;

    for (const m of matches) {
      let pending: Record<string, unknown> = {};
      try {
        pending = m.pendingTeamConfig ? JSON.parse(m.pendingTeamConfig) : {};
      } catch {
        pending = {};
      }
      if (m.teamA === existing.name) {
        if (parsed.name) pending.teamA = parsed.name;
        if (parsed.shortName) pending.teamAShort = parsed.shortName;
        if (parsed.color) pending.teamAColor = parsed.color;
        if (playerNames) pending.teamAPlayers = playerNames;
      }
      if (m.teamB === existing.name) {
        if (parsed.name) pending.teamB = parsed.name;
        if (parsed.shortName) pending.teamBShort = parsed.shortName;
        if (parsed.color) pending.teamBColor = parsed.color;
        if (playerNames) pending.teamBPlayers = playerNames;
      }
      await prisma.match.update({
        where: { id: m.id },
        data: { pendingTeamConfig: JSON.stringify(pending) },
      });
    }

    await recordAudit({
      actor: req.user!,
      action: 'team.update',
      target: id,
      oldValue: { name: existing.name, shortName: existing.shortName },
      newValue: { name: updated.name, shortName: updated.shortName, appliesFrom: 'next_cycle' },
    });

    res.json({
      ...updated,
      players: JSON.parse(updated.playersJson),
      note: 'Changes queued and will apply from the next match cycle (live innings untouched).',
    });
  })
);

adminMatchesTeamsRouter.delete(
  '/teams/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const existing = await prisma.teamConfig.findUnique({ where: { id } });
    if (!existing) throw new AppError(404, 'Team not found', 'NOT_FOUND');
    if (existing.isDefault) {
      throw new AppError(400, 'Default demo teams cannot be deleted (use reset instead).', 'PROTECTED_TEAM');
    }
    await prisma.teamConfig.delete({ where: { id } });
    await recordAudit({
      actor: req.user!,
      action: 'team.delete',
      target: id,
      oldValue: { name: existing.name },
    });
    res.json({ ok: true });
  })
);

adminMatchesTeamsRouter.post(
  '/teams/reset',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    for (const t of [DEMO_TEAM_A, DEMO_TEAM_B]) {
      await prisma.teamConfig.upsert({
        where: { name: t.name },
        update: {
          shortName: t.short,
          color: t.color,
          playersJson: JSON.stringify(t.roster),
          isDefault: true,
        },
        create: {
          name: t.name,
          shortName: t.short,
          color: t.color,
          playersJson: JSON.stringify(t.roster),
          isDefault: true,
        },
      });
    }
    // Queue default rosters for next cycle on demo match
    await prisma.match.update({
      where: { id: 'demo' },
      data: {
        pendingTeamConfig: JSON.stringify({
          teamA: DEMO_TEAM_A.name,
          teamAShort: DEMO_TEAM_A.short,
          teamAColor: DEMO_TEAM_A.color,
          teamAPlayers: DEMO_TEAM_A.players,
          teamB: DEMO_TEAM_B.name,
          teamBShort: DEMO_TEAM_B.short,
          teamBColor: DEMO_TEAM_B.color,
          teamBPlayers: DEMO_TEAM_B.players,
        }),
      },
    });
    await recordAudit({
      actor: req.user!,
      action: 'teams.reset_default',
      target: 'demo',
      newValue: { teams: [DEMO_TEAM_A.name, DEMO_TEAM_B.name], appliesFrom: 'next_cycle' },
    });
    res.json({ ok: true, note: 'Reset queued for next cycle.' });
  })
);

adminMatchesTeamsRouter.get(
  '/teams/export',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const teams = await prisma.teamConfig.findMany({ orderBy: { createdAt: 'asc' } });
    res.setHeader('Content-Disposition', 'attachment; filename="krikbuzz-teams.json"');
    res.json(
      teams.map((t) => ({
        name: t.name,
        shortName: t.shortName,
        color: t.color,
        players: JSON.parse(t.playersJson),
      }))
    );
  })
);

adminMatchesTeamsRouter.post(
  '/teams/import',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const arr = z.array(teamSchema).min(1).max(20).parse(req.body);
    let count = 0;
    for (const t of arr) {
      await prisma.teamConfig.upsert({
        where: { name: t.name },
        update: { shortName: t.shortName, color: t.color, playersJson: JSON.stringify(t.players) },
        create: {
          name: t.name,
          shortName: t.shortName,
          color: t.color,
          playersJson: JSON.stringify(t.players),
          isDefault: false,
        },
      });
      count += 1;
    }
    await recordAudit({
      actor: req.user!,
      action: 'teams.import',
      target: 'teams',
      newValue: { importedCount: count },
    });
    res.json({ ok: true, importedCount: count });
  })
);

// Multiple Matches Manager
const createMatchSchema = z.object({
  id: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,32}$/),
  teamAId: z.string().optional(),
  teamBId: z.string().optional(),
  teamA: z.string().trim().min(2).max(60).optional(),
  teamB: z.string().trim().min(2).max(60).optional(),
  oversLimit: z.coerce.number().int().refine((v) => [5, 10, 20].includes(v), {
    message: 'oversLimit must be 5, 10, or 20',
  }),
  intervalMs: z.coerce.number().int().min(500).max(15000).optional().default(3000),
});

adminMatchesTeamsRouter.get(
  '/matches',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const matches = await prisma.match.findMany({ orderBy: { createdAt: 'asc' } });
    res.json({
      matches: matches.map((m) => ({
        id: m.id,
        title: m.title,
        teamA: m.teamA,
        teamB: m.teamB,
        teamAShort: m.teamAShort,
        teamBShort: m.teamBShort,
        oversLimit: m.oversLimit,
        status: m.status,
        isArchived: m.isArchived,
        scenario: m.scenario,
        intervalMs: m.intervalMs,
        hasPendingTeams: Boolean(m.pendingTeamConfig),
        currentCycle: m.currentCycle,
        currentInnings: m.currentInnings,
        lastSeq: m.lastSeq,
        probabilities: m.probabilitiesJson ? JSON.parse(m.probabilitiesJson) : null,
        simulator: matchSimulator.getStatus(m.id),
      })),
    });
  })
);

adminMatchesTeamsRouter.post(
  '/matches',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = createMatchSchema.parse(req.body);
    const exists = await prisma.match.findUnique({ where: { id: parsed.id } });
    if (exists) throw new AppError(409, `Match '${parsed.id}' already exists`, 'CONFLICT');

    const tA = parsed.teamAId
      ? await prisma.teamConfig.findUnique({ where: { id: parsed.teamAId } })
      : null;
    const tB = parsed.teamBId
      ? await prisma.teamConfig.findUnique({ where: { id: parsed.teamBId } })
      : null;

    const teamAName = tA?.name || parsed.teamA || DEMO_TEAM_A.name;
    const teamBName = tB?.name || parsed.teamB || DEMO_TEAM_B.name;
    const teamAShort = tA?.shortName || teamAName.slice(0, 3).toUpperCase();
    const teamBShort = tB?.shortName || teamBName.slice(0, 3).toUpperCase();
    const teamAPlayers = tA
      ? (JSON.parse(tA.playersJson) as Array<{ name: string; battingOrder: number }>)
          .sort((a, b) => a.battingOrder - b.battingOrder)
          .map((p) => p.name)
      : DEMO_TEAM_A.players;
    const teamBPlayers = tB
      ? (JSON.parse(tB.playersJson) as Array<{ name: string; battingOrder: number }>)
          .sort((a, b) => a.battingOrder - b.battingOrder)
          .map((p) => p.name)
      : DEMO_TEAM_B.players;

    const created = await prisma.match.create({
      data: {
        id: parsed.id,
        title: `${teamAName} vs ${teamBName} · T${parsed.oversLimit} Live`,
        teamA: teamAName,
        teamB: teamBName,
        teamAShort,
        teamBShort,
        teamAColor: tA?.color || '#10b981',
        teamBColor: tB?.color || '#3b82f6',
        teamAPlayers: JSON.stringify(teamAPlayers),
        teamBPlayers: JSON.stringify(teamBPlayers),
        oversLimit: parsed.oversLimit,
        intervalMs: parsed.intervalMs,
        status: 'paused',
      },
    });

    await recordAudit({
      actor: req.user!,
      action: 'match.create',
      target: created.id,
      newValue: { teamA: teamAName, teamB: teamBName, oversLimit: parsed.oversLimit },
    });

    res.status(201).json(created);
  })
);

adminMatchesTeamsRouter.post(
  '/matches/:id/start',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const match = await prisma.match.findUnique({ where: { id } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');
    const status = matchSimulator.start(id, match.intervalMs);
    await recordAudit({ actor: req.user!, action: 'match.start', target: id, newValue: status });
    res.json({ ok: true, simulator: status });
  })
);

adminMatchesTeamsRouter.post(
  '/matches/:id/pause',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const match = await prisma.match.findUnique({ where: { id } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');
    const status = matchSimulator.pause(id);
    await recordAudit({ actor: req.user!, action: 'match.pause', target: id, newValue: status });
    res.json({ ok: true, simulator: status });
  })
);

adminMatchesTeamsRouter.post(
  '/matches/:id/archive',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    if (id === 'demo') {
      throw new AppError(400, 'Demo match cannot be archived or deleted.', 'PROTECTED_MATCH');
    }
    const match = await prisma.match.findUnique({ where: { id } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');
    matchSimulator.pause(id);
    const updated = await prisma.match.update({
      where: { id },
      data: { isArchived: true, status: 'paused' },
    });
    await recordAudit({ actor: req.user!, action: 'match.archive', target: id, oldValue: { isArchived: false }, newValue: { isArchived: true } });
    res.json(updated);
  })
);

// Simulator Scenarios & Probabilities
adminMatchesTeamsRouter.get(
  '/simulator/presets',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({
      presets: Object.entries(SCENARIO_PRESETS).map(([key, val]) => ({
        key,
        ...val,
      })),
      defaultWeights: DEFAULT_WEIGHTS,
    });
  })
);

adminMatchesTeamsRouter.post(
  '/simulator/scenario',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        matchId: z.string().default('demo'),
        scenario: z.string(),
      })
      .parse(req.body);

    const preset = SCENARIO_PRESETS[parsed.scenario];
    if (!preset) {
      throw new AppError(400, 'Unknown scenario preset', 'INVALID_SCENARIO');
    }

    const match = await prisma.match.findUnique({ where: { id: parsed.matchId } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');

    await prisma.match.update({
      where: { id: parsed.matchId },
      data: {
        scenario: parsed.scenario,
        probabilitiesJson: JSON.stringify(preset.weights),
      },
    });

    if (preset.pause) {
      matchSimulator.pause(parsed.matchId);
      const ann = await prisma.announcement.create({
        data: {
          title: 'Rain Delay',
          message: 'Play is temporarily paused due to rain simulation. Stay tuned!',
          type: 'warning',
          expiryMinutes: 15,
          expiresAt: new Date(Date.now() + 15 * 60_000),
          sentAt: new Date(),
          status: 'sent',
          createdById: req.user!.id,
          createdByEmail: req.user!.email,
        },
      });
      const count = wsHub.broadcastAll({
        type: 'announcement',
        id: ann.id,
        title: ann.title,
        message: ann.message,
        level: 'warning',
        expiresAt: ann.expiresAt.toISOString(),
      });
      await prisma.announcement.update({ where: { id: ann.id }, data: { clientCount: count } });
    } else if (match.status === 'paused') {
      matchSimulator.start(parsed.matchId, match.intervalMs);
    }

    await recordAudit({
      actor: req.user!,
      action: 'simulator.scenario',
      target: parsed.matchId,
      oldValue: { scenario: match.scenario },
      newValue: { scenario: parsed.scenario, weights: preset.weights },
    });

    res.json({ ok: true, scenario: parsed.scenario, weights: preset.weights });
  })
);

adminMatchesTeamsRouter.patch(
  '/simulator/probabilities',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        matchId: z.string().default('demo'),
        weights: z.unknown(),
        reset: z.boolean().optional(),
      })
      .parse(req.body);

    const match = await prisma.match.findUnique({ where: { id: parsed.matchId } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');

    const newWeights = parsed.reset ? DEFAULT_WEIGHTS : validateWeights(parsed.weights);
    if (!newWeights) {
      throw new AppError(
        400,
        'All outcome weights must be non-negative numbers with a sum greater than 0.',
        'INVALID_WEIGHTS'
      );
    }

    await prisma.match.update({
      where: { id: parsed.matchId },
      data: {
        scenario: parsed.reset ? 'balanced' : 'custom',
        probabilitiesJson: parsed.reset ? null : JSON.stringify(newWeights),
      },
    });

    await recordAudit({
      actor: req.user!,
      action: parsed.reset ? 'simulator.probabilities_reset' : 'simulator.probabilities_update',
      target: parsed.matchId,
      oldValue: match.probabilitiesJson ? JSON.parse(match.probabilitiesJson) : DEFAULT_WEIGHTS,
      newValue: newWeights,
    });

    res.json({ ok: true, weights: newWeights });
  })
);

// Load test helper (admin-triggered only, max 50 clients, max 1/minute)
let lastLoadTestAt = 0;

adminMatchesTeamsRouter.post(
  '/load-test',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const now = Date.now();
    if (now - lastLoadTestAt < 60_000) {
      const waitSec = Math.ceil((60_000 - (now - lastLoadTestAt)) / 1000);
      throw new AppError(429, `Load test rate-limited. Retry in ${waitSec}s.`, 'RATE_LIMITED');
    }
    lastLoadTestAt = now;

    const parsed = z
      .object({
        matchId: z.string().default('demo'),
        clients: z.coerce.number().int().min(1).max(50).default(25),
      })
      .parse(req.body ?? {});

    const match = await prisma.match.findUnique({ where: { id: parsed.matchId } });
    if (!match) throw new AppError(404, 'Match not found', 'NOT_FOUND');

    const port = env.port;
    const wsUrl = `ws://127.0.0.1:${port}/ws?matchId=${encodeURIComponent(parsed.matchId)}&since=${match.lastSeq}`;

    const sockets = await Promise.all(
      Array.from({ length: parsed.clients }, () => {
        return new Promise<{ ws: WebSocket; receivedAt?: number }>((resolve) => {
          const ws = new WebSocket(wsUrl);
          const entry: { ws: WebSocket; receivedAt?: number } = { ws };
          ws.on('message', (d) => {
            try {
              const m = JSON.parse(d.toString());
              if (m.type === 'ball' && m.seq > match.lastSeq && !entry.receivedAt) {
                entry.receivedAt = Date.now();
              }
            } catch {
              // ignore
            }
          });
          ws.once('open', () => resolve(entry));
          ws.once('error', () => resolve(entry));
        });
      })
    );

    const start = Date.now();
    await matchSimulator.bowlNextBall(parsed.matchId);
    await new Promise((r) => setTimeout(r, 1000));

    const receivedCount = sockets.filter((s) => s.receivedAt && s.receivedAt - start <= 1000).length;
    const latencies = sockets
      .filter((s) => s.receivedAt)
      .map((s) => s.receivedAt! - start);
    const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : null;

    for (const s of sockets) {
      try {
        s.ws.close();
      } catch {
        // ignore
      }
    }

    const report = {
      clientsRequested: parsed.clients,
      receivedWithin1s: receivedCount,
      maxLatencyMs,
      passed: receivedCount === parsed.clients,
      testedAt: new Date().toISOString(),
    };

    await recordAudit({
      actor: req.user!,
      action: 'simulator.load_test',
      target: parsed.matchId,
      newValue: report,
    });

    res.json(report);
  })
);
