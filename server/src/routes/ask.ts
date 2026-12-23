import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { requireAuth } from '../middleware/auth.js';
import { toMatchMeta, type BallRecord } from '../services/scorecard.js';
import {
  answerMatchQuestion,
  computeMatchFacts,
  getSituationSuggestions,
  type AskLanguage,
} from '../services/ask.js';
import { env } from '../config/env.js';
import { getHistoryMeta } from '../services/history.js';

export const askRouter = Router();

const askSchema = z.object({
  question: z.string().trim().min(2, 'Question is required').max(300, 'Question is too long'),
  language: z.enum(['english', 'hinglish', 'hindi']).optional().default('english'),
});

// Ask rate limit: 20 requests / minute per user or IP
const askHits = new Map<string, number[]>();
function checkAskRateLimit(key: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const windowMs = 60_000;
  const maxReqs = 20;
  const history = (askHits.get(key) || []).filter((ts) => ts > now - windowMs);
  if (history.length >= maxReqs) {
    askHits.set(key, history);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((history[0] + windowMs - now) / 1000)) };
  }
  history.push(now);
  askHits.set(key, history);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetAskRateLimits() {
  askHits.clear();
}

function tryExtractUserId(authHeader?: string): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(authHeader.slice(7).trim(), env.jwtSecret) as { sub?: string };
    return decoded?.sub || null;
  } catch {
    return null;
  }
}

const HISTORICAL_INTENT_RE =
  /\b(ipl|t20i|last season|historical|archive|cricsheet|all[- ]time|highest team total|lowest team total|how many matches did|matches won|imported)\b/i;

const NON_IMPORTED_COMP_RE = /\b(bbl|big bash|psl|cpl|odi|test match|ashes|ranji|hundred|sa20|ilt20)\b/i;

async function tryAnswerHistoricalQuestion(
  question: string
): Promise<{ answer: string; refused: boolean; scope: string } | null> {
  if (!HISTORICAL_INTENT_RE.test(question) && !NON_IMPORTED_COMP_RE.test(question)) {
    return null;
  }

  const meta = await getHistoryMeta();
  const scope =
    meta.totalMatches > 0
      ? `Imported Cricsheet data · ${meta.basedOn}`
      : 'No historical archive imported';

  if (NON_IMPORTED_COMP_RE.test(question)) {
    return {
      answer: `I don't have data for that competition in the imported Cricsheet archive. Currently imported scope: ${meta.basedOn}.`,
      refused: true,
      scope,
    };
  }

  if (meta.totalMatches === 0) {
    return {
      answer: 'No historical Cricsheet matches have been imported yet. Run npm run import:cricsheet first.',
      refused: true,
      scope,
    };
  }

  const q = question.toLowerCase();
  const wantsIpl = q.includes('ipl');
  const wantsT20i = q.includes('t20i');
  const matchFilter = wantsIpl
    ? { competition: { contains: 'Premier League' } }
    : wantsT20i
      ? { competition: { contains: 'T20' } }
      : undefined;

  if (/\b(highest team total|highest total|highest score)\b/i.test(q)) {
    const topInn = await prisma.historicalInnings.findFirst({
      where: matchFilter ? { match: matchFilter } : undefined,
      orderBy: { totalRuns: 'desc' },
      include: { match: { select: { competition: true, date: true } } },
    });
    if (!topInn) return { answer: 'No matching historical innings found.', refused: true, scope };
    return {
      answer: `In the imported Cricsheet data (${meta.basedOn}), the highest team total is ${topInn.totalRuns}/${topInn.totalWickets} (${topInn.totalOvers} ov) by ${topInn.team} in ${topInn.match.competition} on ${topInn.match.date.toISOString().slice(0, 10)}.`,
      refused: false,
      scope,
    };
  }

  if (/\b(most runs|top scorer|leading scorer|highest run scorer)\b/i.test(q)) {
    const topBatter = await prisma.historicalBall.groupBy({
      by: ['batter'],
      where: matchFilter ? { match: matchFilter } : undefined,
      _sum: { runsBatter: true },
      orderBy: { _sum: { runsBatter: 'desc' } },
      take: 1,
    });
    if (topBatter.length === 0) return { answer: 'No imported batting records matched that competition.', refused: true, scope };
    return {
      answer: `In the imported Cricsheet data (${meta.basedOn}), ${topBatter[0].batter} has scored the most runs with ${topBatter[0]._sum.runsBatter || 0} runs.`,
      refused: false,
      scope,
    };
  }

  if (/\b(most wickets|top bowler|leading wicket)\b/i.test(q)) {
    const topBowler = await prisma.historicalBall.groupBy({
      by: ['bowler'],
      where: {
        wicketKind: { not: null, notIn: ['run out'] },
        ...(matchFilter ? { match: matchFilter } : {}),
      },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 1,
    });
    if (topBowler.length === 0) return { answer: 'No imported bowling records matched that competition.', refused: true, scope };
    return {
      answer: `In the imported Cricsheet data (${meta.basedOn}), ${topBowler[0].bowler} leads with ${topBowler[0]._count.id} wickets.`,
      refused: false,
      scope,
    };
  }

  const wonMatch = q.match(/how many matches did ([a-z\s]+) win/i);
  if (wonMatch) {
    const teamQuery = wonMatch[1].trim();
    const [wins, played] = await Promise.all([
      prisma.historicalMatch.count({ where: { winner: { contains: teamQuery } } }),
      prisma.historicalMatch.count({
        where: { OR: [{ team1: { contains: teamQuery } }, { team2: { contains: teamQuery } }] },
      }),
    ]);
    if (played === 0) {
      return { answer: `No matches found for "${teamQuery}" in the imported Cricsheet data.`, refused: true, scope };
    }
    return {
      answer: `In the imported Cricsheet data (${meta.basedOn}), ${teamQuery} won ${wins} of ${played} imported matches.`,
      refused: false,
      scope,
    };
  }

  return null;
}

askRouter.get(
  '/matches/:id/ask/suggestions',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');

    const cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: match.currentCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    const facts = computeMatchFacts(toMatchMeta(match), cycleBalls);
    res.json({ suggestions: getSituationSuggestions(facts) });
  })
);

askRouter.post(
  '/matches/:id/ask',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const userId = tryExtractUserId(req.headers.authorization);
    const rateKey = userId || req.ip || 'anon';
    const rate = checkAskRateLimit(rateKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: `Too many questions. Please wait ${rate.retryAfterSeconds}s before asking again.`,
        code: 'ASK_RATE_LIMITED',
        retryAfterSeconds: rate.retryAfterSeconds,
      });
      return;
    }

    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) throw new AppError(404, `Match '${matchId}' not found`, 'MATCH_NOT_FOUND');

    const parsed = askSchema.parse(req.body);
    const language = parsed.language as AskLanguage;
    const start = Date.now();

    const histAnswer = await tryAnswerHistoricalQuestion(parsed.question);
    if (histAnswer) {
      void prisma.askLog
        .create({
          data: {
            matchId,
            question: parsed.question,
            answer: histAnswer.answer,
            refused: histAnswer.refused,
            source: 'historical',
            latencyMs: Date.now() - start,
          },
        })
        .catch(() => {});

      if (userId) {
        void prisma.askHistory
          .create({
            data: { matchId, userId, question: parsed.question, answer: histAnswer.answer, scope: histAnswer.scope, language },
          })
          .catch(() => {});
      }

      res.json({
        answer: histAnswer.answer,
        refused: histAnswer.refused,
        scope: histAnswer.scope,
        language,
      });
      return;
    }

    const cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: match.currentCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    const result = await answerMatchQuestion(parsed.question, toMatchMeta(match), cycleBalls, language);
    const latencyMs = Date.now() - start;

    void prisma.askLog
      .create({
        data: {
          matchId,
          question: parsed.question,
          answer: result.answer,
          refused: result.refused,
          source: !result.refused && env.aiApiKey ? 'ai' : 'deterministic',
          latencyMs,
        },
      })
      .catch(() => {});

    if (userId) {
      void prisma.askHistory
        .create({
          data: { matchId, userId, question: parsed.question, answer: result.answer, scope: result.scope, language },
        })
        .catch(() => {});
    }

    res.json({
      answer: result.answer,
      refused: result.refused,
      card: result.card,
      followUps: result.followUps,
      scope: result.scope,
      language,
    });
  })
);

askRouter.get(
  '/matches/:id/ask/history',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const history = await prisma.askHistory.findMany({
      where: { matchId, userId: req.user!.id },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    res.json({ history });
  })
);

askRouter.delete(
  '/matches/:id/ask/history',
  requireAuth,
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    await prisma.askHistory.deleteMany({
      where: { matchId, userId: req.user!.id },
    });
    res.json({ ok: true });
  })
);

askRouter.post(
  '/matches/:id/ask/feedback',
  asyncHandler(async (req, res) => {
    const matchId = String(req.params.id);
    const parsed = z
      .object({
        question: z.string().trim().min(1).max(300),
        answer: z.string().trim().min(1).max(1000),
        rating: z.enum(['up', 'down']),
        reason: z.string().trim().max(200).optional().nullable(),
      })
      .parse(req.body);

    const userId = tryExtractUserId(req.headers.authorization);
    const created = await prisma.askFeedback.create({
      data: {
        matchId,
        userId,
        question: parsed.question,
        answer: parsed.answer,
        rating: parsed.rating,
        reason: parsed.reason || null,
      },
    });
    res.status(201).json(created);
  })
);
