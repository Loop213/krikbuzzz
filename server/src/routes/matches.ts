import { Router } from 'express';
import { prisma } from '../db/prisma.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { deriveScoreboard, parsePlayers, toMatchMeta, type BallRecord } from '../services/scorecard.js';
import { matchSimulator } from '../services/simulator.js';
import { getSetting } from '../services/settings.js';
import { apiCache } from '../services/cache.js';

export const matchesRouter = Router();

matchesRouter.get(
  '/matches',
  asyncHandler(async (_req, res) => {
    const formatted = await apiCache.getOrSet('matches:list', 2000, async () => {
      const matches = await prisma.match.findMany({
        where: { isArchived: false },
        orderBy: { createdAt: 'asc' },
      });

      return matches.map((m) => ({
        id: m.id,
        title: m.title,
        teamA: m.teamA,
        teamB: m.teamB,
        teamAShort: m.teamAShort,
        teamBShort: m.teamBShort,
        teamAColor: m.teamAColor,
        teamBColor: m.teamBColor,
        teamAPlayers: parsePlayers(m.teamAPlayers),
        teamBPlayers: parsePlayers(m.teamBPlayers),
        oversLimit: m.oversLimit,
        status: m.status,
        scenario: m.scenario,
        currentCycle: m.currentCycle,
        currentInnings: m.currentInnings,
        lastSeq: m.lastSeq,
        target: m.target,
        winner: m.winner,
        simulator: matchSimulator.getStatus(m.id),
      }));
    });

    res.json(formatted);
  })
);

matchesRouter.get(
  '/matches/:id',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const payload = await apiCache.getOrSet(`match:${matchId}:detail`, 1500, async () => {
      const match = await prisma.match.findUnique({ where: { id: matchId } });
      if (!match) return null;

      const [cycleBalls, summaries, maint, flags, slowMode, activeAnnouncements, pinned] = await Promise.all([
        prisma.ball.findMany({
          where: { matchId, matchCycle: match.currentCycle },
          orderBy: { seq: 'asc' },
        }) as Promise<BallRecord[]>,
        prisma.inningsSummary.findMany({
          where: { matchId, matchCycle: match.currentCycle },
          orderBy: { innings: 'asc' },
        }),
        getSetting('maintenance'),
        getSetting('feature_flags'),
        getSetting('chat_slow_mode'),
        prisma.announcement.findMany({
          where: { status: 'sent', expiresAt: { gt: new Date() } },
          orderBy: { sentAt: 'desc' },
          take: 3,
        }),
        prisma.chatMessage.findFirst({
          where: { matchId, isPinned: true },
          select: { id: true, userName: true, text: true },
        }),
      ]);

      const scoreboard = deriveScoreboard(toMatchMeta(match), cycleBalls);

      return {
        match: {
          id: match.id,
          title: match.title,
          teamA: match.teamA,
          teamB: match.teamB,
          teamAShort: match.teamAShort,
          teamBShort: match.teamBShort,
          teamAColor: match.teamAColor,
          teamBColor: match.teamBColor,
          oversLimit: match.oversLimit,
          status: match.status,
          scenario: match.scenario,
          currentCycle: match.currentCycle,
          currentInnings: match.currentInnings,
          lastSeq: match.lastSeq,
          target: match.target,
          winner: match.winner,
          simulator: matchSimulator.getStatus(match.id),
        },
        scoreboard,
        summaries: summaries.map((s) => ({
          innings: s.innings,
          matchCycle: s.matchCycle,
          battingTeam: s.battingTeam,
          totalRuns: s.totalRuns,
          totalWickets: s.totalWickets,
          oversCompleted: s.oversCompleted,
          highlights: (() => {
            try {
              return JSON.parse(s.highlights) as string[];
            } catch {
              return [];
            }
          })(),
        })),
        maintenance: maint,
        featureFlags: flags,
        slowModeSeconds: slowMode.seconds,
        pinnedChat: pinned,
        announcements: activeAnnouncements.map((a) => ({
          id: a.id,
          title: a.title,
          message: a.message,
          level: a.type,
          expiresAt: a.expiresAt.toISOString(),
        })),
      };
    });

    if (!payload) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    res.json(payload);
  })
);

matchesRouter.get(
  '/matches/:id/scoreboard',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const scoreboard = await apiCache.getOrSet(`match:${matchId}:scoreboard`, 1500, async () => {
      const match = await prisma.match.findUnique({ where: { id: matchId } });
      if (!match) return null;

      const cycleBalls = (await prisma.ball.findMany({
        where: { matchId, matchCycle: match.currentCycle },
        orderBy: { seq: 'asc' },
      })) as BallRecord[];

      return deriveScoreboard(toMatchMeta(match), cycleBalls);
    });

    if (!scoreboard) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    res.json(scoreboard);
  })
);

matchesRouter.get(
  '/matches/:id/balls',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const rawSince = req.query.since;
    let since = 0;
    if (rawSince !== undefined) {
      const parsed = Number(rawSince);
      if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
        throw new AppError(400, 'since must be a non-negative integer', 'INVALID_SINCE');
      }
      since = parsed;
    }

    const balls = await prisma.ball.findMany({
      where: {
        matchId,
        seq: { gt: since },
      },
      orderBy: { seq: 'asc' },
    });

    res.json({
      balls: balls.map((b) => ({
        seq: b.seq,
        matchId: b.matchId,
        matchCycle: b.matchCycle,
        innings: b.innings,
        over: b.over,
        ballInOver: b.ballInOver,
        legalBall: b.legalBall,
        runs: b.runs,
        batRuns: b.batRuns,
        extraRuns: b.extraRuns,
        extraType: b.extraType,
        wicket: b.wicket,
        wicketType: b.wicketType,
        batsman: b.batsman,
        nonStriker: b.nonStriker,
        bowler: b.bowler,
        battingTeam: b.battingTeam,
        bowlingTeam: b.bowlingTeam,
        commentary: b.commentary,
        totalRuns: b.totalRuns,
        totalWickets: b.totalWickets,
        oversCompleted: b.oversCompleted,
        runRate: b.runRate,
        target: b.target,
        requiredRunRate: b.requiredRunRate,
        inningsEnded: b.inningsEnded,
        matchEnded: b.matchEnded,
        winner: b.winner,
        timestamp: b.timestamp.toISOString(),
      })),
    });
  })
);
