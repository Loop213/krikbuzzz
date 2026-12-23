import { Router } from 'express';
import { prisma } from '../db/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { recordAudit } from '../services/audit.js';
import {
  computeHistoricalScorecard,
  CRICSHEET_ATTRIBUTION,
  getHistoricalPlayerStats,
  getHistoricalTeamStats,
  getHistoryMeta,
  searchHistoricalPlayers,
} from '../services/history.js';

export const historyRouter = Router();

// GET /api/history/meta
historyRouter.get(
  '/history/meta',
  asyncHandler(async (_req, res) => {
    res.json(await getHistoryMeta());
  })
);

// GET /api/history/matches?competition=&team=&from=&to=&search=&page=&limit=
historyRouter.get(
  '/history/matches',
  asyncHandler(async (req, res) => {
    const competition = String(req.query.competition || '').trim();
    const team = String(req.query.team || '').trim();
    const search = String(req.query.search || '').trim();
    const fromStr = String(req.query.from || '').trim();
    const toStr = String(req.query.to || '').trim();
    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit || '12'), 10) || 12));

    const where: Record<string, unknown> = {};
    const andClauses: Array<Record<string, unknown>> = [];

    if (competition) {
      andClauses.push({ competition: { contains: competition } });
    }
    if (team) {
      andClauses.push({
        OR: [{ team1: { contains: team } }, { team2: { contains: team } }],
      });
    }
    if (search) {
      andClauses.push({
        OR: [
          { team1: { contains: search } },
          { team2: { contains: search } },
          { venue: { contains: search } },
          { competition: { contains: search } },
          { resultText: { contains: search } },
        ],
      });
    }
    if (fromStr) {
      const d = new Date(fromStr);
      if (!Number.isNaN(d.getTime())) andClauses.push({ date: { gte: d } });
    }
    if (toStr) {
      const d = new Date(toStr);
      if (!Number.isNaN(d.getTime())) {
        d.setUTCHours(23, 59, 59, 999);
        andClauses.push({ date: { lte: d } });
      }
    }
    if (andClauses.length > 0) where.AND = andClauses;

    const [total, matches] = await Promise.all([
      prisma.historicalMatch.count({ where }),
      prisma.historicalMatch.findMany({
        where,
        orderBy: { date: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          innings: { orderBy: { inningsNumber: 'asc' } },
        },
      }),
    ]);

    res.json({
      matches,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      attribution: CRICSHEET_ATTRIBUTION,
    });
  })
);

// GET /api/history/matches/:id
historyRouter.get(
  '/history/matches/:id',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const match = await prisma.historicalMatch.findUnique({
      where: { id },
      include: { innings: { orderBy: { inningsNumber: 'asc' } } },
    });
    if (!match) {
      throw new AppError(404, 'Historical match not found', 'NOT_FOUND');
    }
    res.json({ match, attribution: CRICSHEET_ATTRIBUTION });
  })
);

// GET /api/history/matches/:id/balls?innings=&page=&limit=
historyRouter.get(
  '/history/matches/:id/balls',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const exists = await prisma.historicalMatch.findUnique({ where: { id: matchId }, select: { id: true } });
    if (!exists) throw new AppError(404, 'Historical match not found', 'NOT_FOUND');

    const inningsNum = req.query.innings ? Number.parseInt(String(req.query.innings), 10) : null;
    const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || '60'), 10) || 60));

    const where = {
      matchId,
      ...(inningsNum && Number.isFinite(inningsNum) ? { inningsNumber: inningsNum } : {}),
    };

    const [total, balls] = await Promise.all([
      prisma.historicalBall.count({ where }),
      prisma.historicalBall.findMany({
        where,
        orderBy: [{ inningsNumber: 'asc' }, { over: 'asc' }, { ball: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    res.json({
      balls,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      attribution: CRICSHEET_ATTRIBUTION,
    });
  })
);

// GET /api/history/matches/:id/scorecard
historyRouter.get(
  '/history/matches/:id/scorecard',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const card = await computeHistoricalScorecard(matchId);
    if (!card) throw new AppError(404, 'Historical match not found', 'NOT_FOUND');
    res.json(card);
  })
);

// GET /api/history/players/search?q=
historyRouter.get(
  '/history/players/search',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim();
    const players = await searchHistoricalPlayers(q);
    res.json({ players, attribution: CRICSHEET_ATTRIBUTION });
  })
);

// GET /api/history/players/:name/stats
historyRouter.get(
  '/history/players/:name/stats',
  asyncHandler(async (req, res) => {
    const name = decodeURIComponent(String(req.params.name));
    const stats = await getHistoricalPlayerStats(name);
    if (!stats) throw new AppError(404, `No historical data found for player '${name}'`, 'NOT_FOUND');
    res.json(stats);
  })
);

// GET /api/history/teams/:team/stats
historyRouter.get(
  '/history/teams/:team/stats',
  asyncHandler(async (req, res) => {
    const team = decodeURIComponent(String(req.params.team));
    const stats = await getHistoricalTeamStats(team);
    if (!stats) throw new AppError(404, `No historical data found for team '${team}'`, 'NOT_FOUND');
    res.json(stats);
  })
);

// --- Admin History Routes ---

historyRouter.get(
  '/admin/history/status',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const meta = await getHistoryMeta();
    const logs = await prisma.historicalImportLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    res.json({ meta, logs });
  })
);

let importRunning = false;

historyRouter.post(
  '/admin/history/import',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (importRunning) {
      throw new AppError(409, 'A Cricsheet import job is already running.', 'IMPORT_IN_PROGRESS');
    }

    await recordAudit({
      actor: req.user!,
      action: 'history.import_trigger',
      target: 'cricsheet',
      newValue: { triggeredBy: req.user!.email },
    });

    // Dynamically import script so server startup doesn't fail if script isn't present in minimal containers
    const { spawn } = await import('node:child_process');
    const path = await import('node:path');
    const scriptPath = path.resolve(process.cwd(), 'scripts/import-cricsheet.mjs');

    importRunning = true;
    const child = spawn(process.execPath, [scriptPath], {
      env: { ...process.env },
      stdio: 'ignore',
    });
    child.on('exit', () => {
      importRunning = false;
    });
    child.on('error', () => {
      importRunning = false;
    });
    child.unref?.();

    res.status(202).json({
      ok: true,
      message: 'Cricsheet import started in the background. Check /api/admin/history/status for progress.',
    });
  })
);
