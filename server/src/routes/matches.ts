import { Router } from 'express';
import { prisma } from '../db/prisma.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { deriveScoreboard, parsePlayers, toMatchMeta, type BallRecord } from '../services/scorecard.js';
import { matchSimulator } from '../services/simulator.js';

export const matchesRouter = Router();

matchesRouter.get(
  '/matches',
  asyncHandler(async (_req, res) => {
    const matches = await prisma.match.findMany({
      orderBy: { createdAt: 'asc' },
    });

    const formatted = matches.map((m) => ({
      id: m.id,
      title: m.title,
      teamA: m.teamA,
      teamB: m.teamB,
      teamAShort: m.teamAShort,
      teamBShort: m.teamBShort,
      teamAPlayers: parsePlayers(m.teamAPlayers),
      teamBPlayers: parsePlayers(m.teamBPlayers),
      oversLimit: m.oversLimit,
      status: m.status,
      currentCycle: m.currentCycle,
      currentInnings: m.currentInnings,
      lastSeq: m.lastSeq,
      target: m.target,
      winner: m.winner,
      simulator: matchSimulator.getStatus(m.id),
    }));

    res.json(formatted);
  })
);

matchesRouter.get(
  '/matches/:id',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: match.currentCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    const scoreboard = deriveScoreboard(toMatchMeta(match), cycleBalls);
    const summaries = await prisma.inningsSummary.findMany({
      where: { matchId, matchCycle: match.currentCycle },
      orderBy: { innings: 'asc' },
    });

    res.json({
      match: {
        id: match.id,
        title: match.title,
        teamA: match.teamA,
        teamB: match.teamB,
        teamAShort: match.teamAShort,
        teamBShort: match.teamBShort,
        oversLimit: match.oversLimit,
        status: match.status,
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
    });
  })
);

matchesRouter.get(
  '/matches/:id/scoreboard',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) {
      throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');
    }

    const cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: match.currentCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    res.json(deriveScoreboard(toMatchMeta(match), cycleBalls));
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
