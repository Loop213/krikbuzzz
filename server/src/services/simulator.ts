import { prisma } from '../db/prisma.js';
import { env } from '../config/env.js';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  computeInningsState,
  formatOvers,
  getTeamsForCycleInnings,
  isInningsComplete,
  toMatchMeta,
  type BallRecord,
} from './scorecard.js';
import { buildInningsHighlights, buildTemplateCommentary } from './commentary.js';
import { wsHub } from './wsHub.js';
import { getLeaderboard, scoreCompletedOver } from './predictions.js';
import { generateAiBallCommentary } from './ai.js';

export type OutcomeKind = 'dot' | '1' | '2' | '3' | '4' | '6' | 'wicket' | 'wide' | 'no-ball';

export interface OutcomeWeights {
  dot: number;
  '1': number;
  '2': number;
  '3': number;
  '4': number;
  '6': number;
  wicket: number;
  wide: number;
  'no-ball': number;
}

export const DEFAULT_WEIGHTS: OutcomeWeights = {
  dot: 28,
  '1': 28,
  '2': 12,
  '3': 3,
  '4': 12,
  '6': 6,
  wicket: 5,
  wide: 3.5,
  'no-ball': 2.5,
};

export const SCENARIO_PRESETS: Record<
  string,
  { label: string; description: string; weights: OutcomeWeights; pause?: boolean }
> = {
  balanced: {
    label: 'Balanced T20',
    description: 'Standard realistic T20 scoring rates and wicket frequency.',
    weights: { ...DEFAULT_WEIGHTS },
  },
  close_chase: {
    label: 'Close Chase',
    description: 'Tense finishing tempo with singles, doubles, boundaries, and pressure wickets.',
    weights: { dot: 20, '1': 30, '2': 18, '3': 3, '4': 13, '6': 6, wicket: 7, wide: 2, 'no-ball': 1 },
  },
  high_scoring: {
    label: 'High Scoring',
    description: 'Boundary-fest with lots of fours and sixes.',
    weights: { dot: 12, '1': 20, '2': 10, '3': 2, '4': 26, '6': 20, wicket: 3, wide: 4, 'no-ball': 3 },
  },
  collapse: {
    label: 'Collapse (Quick Wickets)',
    description: 'High wicket frequency simulating a dramatic batting collapse.',
    weights: { dot: 38, '1': 18, '2': 5, '3': 1, '4': 6, '6': 2, wicket: 26, wide: 2, 'no-ball': 2 },
  },
  super_over: {
    label: 'Super Over Finish',
    description: 'All-or-nothing hits or wickets.',
    weights: { dot: 10, '1': 10, '2': 8, '3': 2, '4': 24, '6': 26, wicket: 16, wide: 2, 'no-ball': 2 },
  },
  rain_pause: {
    label: 'Rain Pause Simulation',
    description: 'Pauses simulator and broadcasts a rain-delay announcement.',
    weights: { ...DEFAULT_WEIGHTS },
    pause: true,
  },
};

export interface BallOutcome {
  kind: OutcomeKind;
  legalBall: boolean;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: 'wide' | 'no-ball' | null;
  wicket: boolean;
  wicketType: string | null;
}

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught & bowled', 'run out', 'stumped'];

export function validateWeights(input: unknown): OutcomeWeights | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  const keys: OutcomeKind[] = ['dot', '1', '2', '3', '4', '6', 'wicket', 'wide', 'no-ball'];
  const out = {} as OutcomeWeights;
  let sum = 0;

  for (const k of keys) {
    const val = Number(obj[k] ?? 0);
    if (!Number.isFinite(val) || val < 0) return null;
    out[k] = val;
    sum += val;
  }
  if (sum <= 0) return null;
  return out;
}

export function rollBallOutcome(
  rng: () => number = Math.random,
  weights: OutcomeWeights = DEFAULT_WEIGHTS
): BallOutcome {
  const keys: OutcomeKind[] = ['dot', '1', '2', '3', '4', '6', 'wicket', 'wide', 'no-ball'];
  const total = keys.reduce((acc, k) => acc + Math.max(0, weights[k]), 0) || 1;
  let pick = rng() * total;
  let chosen: OutcomeKind = 'dot';

  for (const k of keys) {
    pick -= Math.max(0, weights[k]);
    if (pick <= 0) {
      chosen = k;
      break;
    }
  }

  switch (chosen) {
    case 'dot':
      return { kind: 'dot', legalBall: true, runs: 0, batRuns: 0, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
    case '1':
      return { kind: '1', legalBall: true, runs: 1, batRuns: 1, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
    case '2':
      return { kind: '2', legalBall: true, runs: 2, batRuns: 2, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
    case '3':
      return { kind: '3', legalBall: true, runs: 3, batRuns: 3, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
    case '4':
      return { kind: '4', legalBall: true, runs: 4, batRuns: 4, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
    case '6':
      return { kind: '6', legalBall: true, runs: 6, batRuns: 6, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
    case 'wicket': {
      const wt = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length) % WICKET_TYPES.length];
      return { kind: 'wicket', legalBall: true, runs: 0, batRuns: 0, extraRuns: 0, extraType: null, wicket: true, wicketType: wt };
    }
    case 'wide':
      return { kind: 'wide', legalBall: false, runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', wicket: false, wicketType: null };
    case 'no-ball': {
      const nbBat = rng() < 0.35 ? (rng() < 0.6 ? 1 : 4) : 0;
      return {
        kind: 'no-ball',
        legalBall: false,
        runs: 1 + nbBat,
        batRuns: nbBat,
        extraRuns: 1,
        extraType: 'no-ball',
        wicket: false,
        wicketType: null,
      };
    }
  }
}

interface SimulatorHandle {
  timer: NodeJS.Timeout | null;
  intervalMs: number;
  running: boolean;
  inFlight: Promise<unknown> | null;
  lastBallAt: string | null;
}

class MatchSimulator {
  private handles = new Map<string, SimulatorHandle>();
  private cachedSystemUserId: string | null = null;

  private async getSystemUserId(): Promise<string | null> {
    if (this.cachedSystemUserId) return this.cachedSystemUserId;
    try {
      const user = await prisma.user.findFirst({
        where: { role: { in: ['super_admin', 'admin', 'moderator'] } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (user) {
        this.cachedSystemUserId = user.id;
        return user.id;
      }
      const anyUser = await prisma.user.findFirst({ select: { id: true } });
      if (anyUser) {
        this.cachedSystemUserId = anyUser.id;
        return anyUser.id;
      }
    } catch {
      // ignore lookup errors
    }
    return null;
  }

  private async emitSystemMessage(matchId: string, text: string): Promise<void> {
    try {
      const systemUserId = await this.getSystemUserId();
      if (!systemUserId) return;
      const saved = await prisma.chatMessage.create({
        data: {
          matchId,
          userId: systemUserId,
          userName: 'Match Centre',
          text,
          isSystem: true,
          moderationStatus: 'approved',
        },
      });
      wsHub.broadcast(matchId, {
        type: 'system',
        id: saved.id,
        matchId: saved.matchId,
        text: saved.text,
        isSystem: true,
        createdAt: saved.createdAt.toISOString(),
      });
    } catch (err) {
      console.error('[simulator] system message error:', err);
    }
  }

  private getOrCreateHandle(matchId: string): SimulatorHandle {
    let h = this.handles.get(matchId);
    if (!h) {
      h = {
        timer: null,
        intervalMs: env.simulatorIntervalMs,
        running: false,
        inFlight: null,
        lastBallAt: null,
      };
      this.handles.set(matchId, h);
    }
    return h;
  }

  start(matchId: string, intervalMs?: number): { running: boolean; intervalMs: number } {
    const handle = this.getOrCreateHandle(matchId);
    if (intervalMs && Number.isFinite(intervalMs)) {
      handle.intervalMs = Math.max(250, Math.min(30_000, Math.floor(intervalMs)));
    }
    if (handle.timer) {
      clearInterval(handle.timer);
      handle.timer = null;
    }
    handle.running = true;
    handle.timer = setInterval(() => {
      void this.bowlNextBall(matchId).catch((err) => {
        console.error(`[simulator:${matchId}] tick error:`, err);
      });
    }, handle.intervalMs);
    handle.timer.unref?.();

    void prisma.match
      .update({ where: { id: matchId }, data: { status: 'live', intervalMs: handle.intervalMs } })
      .catch(() => {});

    return { running: true, intervalMs: handle.intervalMs };
  }

  pause(matchId: string): { running: boolean; intervalMs: number } {
    const handle = this.getOrCreateHandle(matchId);
    if (handle.timer) {
      clearInterval(handle.timer);
      handle.timer = null;
    }
    handle.running = false;

    void prisma.match
      .update({ where: { id: matchId }, data: { status: 'paused' } })
      .catch(() => {});

    return { running: false, intervalMs: handle.intervalMs };
  }

  setSpeed(matchId: string, intervalMs: number): { running: boolean; intervalMs: number } {
    const handle = this.getOrCreateHandle(matchId);
    const clamped = Math.max(250, Math.min(30_000, Math.floor(intervalMs)));
    handle.intervalMs = clamped;
    void prisma.match.update({ where: { id: matchId }, data: { intervalMs: clamped } }).catch(() => {});
    if (handle.running) {
      return this.start(matchId, clamped);
    }
    return { running: false, intervalMs: clamped };
  }

  getStatus(matchId: string): { running: boolean; intervalMs: number; lastBallAt: string | null } {
    const handle = this.handles.get(matchId);
    return {
      running: handle?.running ?? false,
      intervalMs: handle?.intervalMs ?? env.simulatorIntervalMs,
      lastBallAt: handle?.lastBallAt ?? null,
    };
  }

  stopAll(): void {
    for (const handle of this.handles.values()) {
      if (handle.timer) {
        clearInterval(handle.timer);
        handle.timer = null;
      }
      handle.running = false;
    }
  }

  async bowlNextBall(matchId: string, forcedOutcome?: BallOutcome): Promise<BallRecord> {
    const handle = this.getOrCreateHandle(matchId);
    const previous = handle.inFlight ?? Promise.resolve();

    const task = previous
      .catch(() => {})
      .then(() => this.executeBall(matchId, forcedOutcome));

    handle.inFlight = task;
    try {
      return await task;
    } finally {
      if (handle.inFlight === task) {
        handle.inFlight = null;
      }
    }
  }

  private async executeBall(matchId: string, forcedOutcome?: BallOutcome): Promise<BallRecord> {
    // Perform read + state computation OUTSIDE the interactive DB transaction
    // (per-match serialization is guaranteed by handle.inFlight)
    // so cross-region Neon latency never hits Prisma's 5s transaction timeout (P2028).
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) {
      throw new Error(`Match '${matchId}' not found`);
    }

    let meta = toMatchMeta(match);
    let activeCycle = match.currentCycle;
    let activeInnings = match.currentInnings;
    let target = match.target;
    let appliedPendingTeamConfig = false;
    let nextMatchTeamUpdates: Record<string, string> = {};

    let cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: activeCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    const lastBallInCycle = cycleBalls[cycleBalls.length - 1];
    if (lastBallInCycle?.matchEnded) {
      activeCycle += 1;
      activeInnings = 1;
      target = null;
      cycleBalls = [];

      // Apply queued Team/Player config ONLY at the start of a new cycle (never corrupts a live innings!)
      if (match.pendingTeamConfig) {
        try {
          const cfg = JSON.parse(match.pendingTeamConfig) as {
            teamA?: string;
            teamAShort?: string;
            teamAColor?: string;
            teamAPlayers?: string[];
            teamB?: string;
            teamBShort?: string;
            teamBColor?: string;
            teamBPlayers?: string[];
          };
          if (cfg.teamA) {
            meta.teamA = cfg.teamA;
            nextMatchTeamUpdates.teamA = cfg.teamA;
          }
          if (cfg.teamAShort) {
            meta.teamAShort = cfg.teamAShort;
            nextMatchTeamUpdates.teamAShort = cfg.teamAShort;
          }
          if (cfg.teamAColor) nextMatchTeamUpdates.teamAColor = cfg.teamAColor;
          if (Array.isArray(cfg.teamAPlayers) && cfg.teamAPlayers.length >= 2) {
            meta.teamAPlayers = cfg.teamAPlayers;
            nextMatchTeamUpdates.teamAPlayers = JSON.stringify(cfg.teamAPlayers);
          }
          if (cfg.teamB) {
            meta.teamB = cfg.teamB;
            nextMatchTeamUpdates.teamB = cfg.teamB;
          }
          if (cfg.teamBShort) {
            meta.teamBShort = cfg.teamBShort;
            nextMatchTeamUpdates.teamBShort = cfg.teamBShort;
          }
          if (cfg.teamBColor) nextMatchTeamUpdates.teamBColor = cfg.teamBColor;
          if (Array.isArray(cfg.teamBPlayers) && cfg.teamBPlayers.length >= 2) {
            meta.teamBPlayers = cfg.teamBPlayers;
            nextMatchTeamUpdates.teamBPlayers = JSON.stringify(cfg.teamBPlayers);
          }
          appliedPendingTeamConfig = true;
        } catch {
          // ignore malformed queued config
        }
      }
    } else if (lastBallInCycle?.inningsEnded && activeInnings === 1) {
      activeInnings = 2;
      const inn1Runs = cycleBalls
        .filter((b) => b.innings === 1)
        .reduce((sum, b) => sum + b.runs, 0);
      target = inn1Runs + 1;
    }

    const inningsBalls = cycleBalls.filter((b) => b.innings === activeInnings);
    const teams = getTeamsForCycleInnings(meta, activeCycle, activeInnings);

    const state = computeInningsState(
      inningsBalls,
      teams.battingTeam,
      teams.bowlingTeam,
      teams.battingPlayers,
      teams.bowlingPlayers,
      meta.oversLimit,
      activeInnings === 2 ? target : null
    );

    // Resolve outcome weights (custom JSON > scenario preset > default)
    let weights = DEFAULT_WEIGHTS;
    if (match.probabilitiesJson) {
      try {
        const parsed = validateWeights(JSON.parse(match.probabilitiesJson));
        if (parsed) weights = parsed;
      } catch {
        // fallback to default
      }
    } else if (match.scenario && SCENARIO_PRESETS[match.scenario]) {
      weights = SCENARIO_PRESETS[match.scenario].weights;
    }

    const outcome = forcedOutcome ?? rollBallOutcome(Math.random, weights);

    const newTotalRuns = state.totalRuns + outcome.runs;
    const newTotalWickets = state.totalWickets + (outcome.wicket ? 1 : 0);
    const newLegalBalls = state.legalBalls + (outcome.legalBall ? 1 : 0);
    const oversCompleted = formatOvers(newLegalBalls);
    const runRate = calculateRunRate(newTotalRuns, newLegalBalls);

    const overNumber = Math.floor(state.legalBalls / 6) + 1;
    const ballInOver = outcome.legalBall ? (state.legalBalls % 6) + 1 : state.legalBalls % 6;

    const requiredRunRate =
      activeInnings === 2 && target !== null
        ? calculateRequiredRunRate(target, newTotalRuns, newLegalBalls, meta.oversLimit)
        : null;

    const endCheck = isInningsComplete({
      totalWickets: newTotalWickets,
      legalBalls: newLegalBalls,
      oversLimit: meta.oversLimit,
      target: activeInnings === 2 ? target : null,
      totalRuns: newTotalRuns,
    });

    const inningsEnded = endCheck.ended;
    const matchEnded = activeInnings === 2 && inningsEnded;

    let winner: string | null = null;
    if (matchEnded) {
      if (endCheck.reason === 'chase_won') {
        winner = teams.battingTeam;
      } else if (target !== null && newTotalRuns === target - 1) {
        winner = 'Tie';
      } else {
        winner = teams.bowlingTeam;
      }
    }

    const commentary = buildTemplateCommentary({
      batsman: state.striker,
      bowler: state.bowler,
      runs: outcome.runs,
      batRuns: outcome.batRuns,
      extraType: outcome.extraType,
      wicket: outcome.wicket,
      wicketType: outcome.wicketType,
      totalRuns: newTotalRuns,
      totalWickets: newTotalWickets,
      oversCompleted,
      inningsEnded,
      matchEnded,
      winner,
    });

    const savedBall = await prisma.$transaction(
      async (tx) => {
        const updatedMatch = await tx.match.update({
          where: { id: matchId },
          data: {
            lastSeq: { increment: 1 },
            currentCycle: activeCycle,
            currentInnings: activeInnings,
            target: activeInnings === 2 ? target : null,
            winner: matchEnded ? winner : null,
            ...nextMatchTeamUpdates,
            ...(appliedPendingTeamConfig ? { pendingTeamConfig: null } : {}),
          },
          select: { lastSeq: true },
        });

        return tx.ball.create({
          data: {
            matchId,
            seq: updatedMatch.lastSeq,
            matchCycle: activeCycle,
            innings: activeInnings,
            over: overNumber,
            ballInOver,
            legalBall: outcome.legalBall,
            runs: outcome.runs,
            batRuns: outcome.batRuns,
            extraRuns: outcome.extraRuns,
            extraType: outcome.extraType,
            wicket: outcome.wicket,
            wicketType: outcome.wicketType,
            batsman: state.striker,
            nonStriker: state.nonStriker,
            bowler: state.bowler,
            battingTeam: teams.battingTeam,
            bowlingTeam: teams.bowlingTeam,
            commentary,
            commentarySource: 'template',
            totalRuns: newTotalRuns,
            totalWickets: newTotalWickets,
            oversCompleted,
            runRate,
            target: activeInnings === 2 ? target : null,
            requiredRunRate,
            inningsEnded,
            matchEnded,
            winner,
          },
        });
      },
      { maxWait: 10_000, timeout: 15_000 }
    );

    const handle = this.getOrCreateHandle(matchId);
    handle.lastBallAt = savedBall.timestamp.toISOString();

    const overCompleted = outcome.legalBall && ballInOver === 6;
    const inningsBallsAfter = inningsEnded ? [...inningsBalls, savedBall as BallRecord] : [];

    // Compute batsman milestone (50 / 100) before emitting system messages
    const prevBatterRuns = inningsBalls
      .filter((b) => b.batsman === savedBall.batsman)
      .reduce((sum, b) => sum + b.batRuns, 0);
    const nextBatterRuns = prevBatterRuns + savedBall.batRuns;

    wsHub.broadcastBall(matchId, savedBall);

    // Emit non-rate-limited system messages for key match moments
    if (savedBall.wicket) {
      void this.emitSystemMessage(
        matchId,
        `WICKET! ${savedBall.batsman} is out (${savedBall.wicketType || 'out'}) off ${savedBall.bowler}. Score: ${savedBall.totalRuns}/${savedBall.totalWickets} (${savedBall.oversCompleted} ov).`
      );
    } else if (prevBatterRuns < 100 && nextBatterRuns >= 100) {
      void this.emitSystemMessage(
        matchId,
        `CENTURY! ${savedBall.batsman} reaches 100 runs for ${savedBall.battingTeam}!`
      );
    } else if (prevBatterRuns < 50 && nextBatterRuns >= 50) {
      void this.emitSystemMessage(
        matchId,
        `FIFTY! ${savedBall.batsman} brings up a half-century (50+) for ${savedBall.battingTeam}!`
      );
    }

    if (savedBall.matchEnded) {
      void this.emitSystemMessage(
        matchId,
        savedBall.winner === 'Tie'
          ? `Match Result: Scores level — Match tied!`
          : `Match Result: ${savedBall.winner} wins!`
      );
    } else if (savedBall.inningsEnded && savedBall.innings === 1) {
      void this.emitSystemMessage(
        matchId,
        `Innings Break: ${savedBall.battingTeam} finish on ${savedBall.totalRuns}/${savedBall.totalWickets} (${savedBall.oversCompleted} ov). Target is ${savedBall.totalRuns + 1}.`
      );
    }

    if (overCompleted || savedBall.inningsEnded) {
      void this.handleOverScoring(matchId, savedBall.matchCycle, savedBall.innings, savedBall.over);
    }

    if (savedBall.inningsEnded) {
      void this.handleInningsSummary(savedBall, inningsBallsAfter);
    }

    if (env.aiApiKey) {
      void this.enhanceCommentaryAsync(savedBall);
    }

    return savedBall;
  }

  private async handleOverScoring(
    matchId: string,
    matchCycle: number,
    innings: number,
    over: number
  ): Promise<void> {
    try {
      const outcome = await scoreCompletedOver({ matchId, matchCycle, innings, over });
      if (outcome.scoredCount > 0) {
        const leaderboard = await getLeaderboard(matchId);
        wsHub.broadcast(matchId, {
          type: 'prediction_result',
          matchId,
          matchCycle,
          innings,
          over,
          actualRuns: outcome.actualRuns,
          actualBucket: outcome.actualBucket,
          results: outcome.results,
        });
        wsHub.broadcast(matchId, {
          type: 'leaderboard',
          matchId,
          leaderboard: leaderboard as unknown as Array<Record<string, unknown>>,
        });
        void this.emitSystemMessage(
          matchId,
          `Over ${over} (Inn ${innings}) settled: ${outcome.actualRuns} runs (bucket ${outcome.actualBucket}). ${outcome.scoredCount} prediction(s) scored.`
        );
      }
    } catch (err) {
      console.error('[simulator] prediction scoring error:', err);
    }
  }

  private async handleInningsSummary(
    ball: {
      matchId: string;
      matchCycle: number;
      innings: number;
      battingTeam: string;
      totalRuns: number;
      totalWickets: number;
      oversCompleted: string;
    },
    inningsBalls: BallRecord[]
  ): Promise<void> {
    try {
      const highlights = buildInningsHighlights(
        inningsBalls,
        ball.battingTeam,
        ball.totalRuns,
        ball.totalWickets,
        ball.oversCompleted
      );

      await prisma.inningsSummary.upsert({
        where: {
          matchId_matchCycle_innings: {
            matchId: ball.matchId,
            matchCycle: ball.matchCycle,
            innings: ball.innings,
          },
        },
        update: {
          totalRuns: ball.totalRuns,
          totalWickets: ball.totalWickets,
          oversCompleted: ball.oversCompleted,
          highlights: JSON.stringify(highlights),
        },
        create: {
          matchId: ball.matchId,
          matchCycle: ball.matchCycle,
          innings: ball.innings,
          battingTeam: ball.battingTeam,
          totalRuns: ball.totalRuns,
          totalWickets: ball.totalWickets,
          oversCompleted: ball.oversCompleted,
          highlights: JSON.stringify(highlights),
        },
      });

      wsHub.broadcast(ball.matchId, {
        type: 'innings_summary',
        matchId: ball.matchId,
        matchCycle: ball.matchCycle,
        innings: ball.innings,
        battingTeam: ball.battingTeam,
        totalRuns: ball.totalRuns,
        totalWickets: ball.totalWickets,
        oversCompleted: ball.oversCompleted,
        highlights,
      });
    } catch (err) {
      console.error('[simulator] innings summary error:', err);
    }
  }

  private async enhanceCommentaryAsync(ball: {
    id: number;
    matchId: string;
    seq: number;
    batsman: string;
    bowler: string;
    battingTeam: string;
    bowlingTeam: string;
    runs: number;
    batRuns: number;
    extraType: string | null;
    wicket: boolean;
    wicketType: string | null;
    totalRuns: number;
    totalWickets: number;
    oversCompleted: string;
    innings: number;
    target: number | null;
  }): Promise<void> {
    try {
      const enhanced = await generateAiBallCommentary({
        batsman: ball.batsman,
        bowler: ball.bowler,
        battingTeam: ball.battingTeam,
        bowlingTeam: ball.bowlingTeam,
        runs: ball.runs,
        batRuns: ball.batRuns,
        extraType: ball.extraType,
        wicket: ball.wicket,
        wicketType: ball.wicketType,
        totalRuns: ball.totalRuns,
        totalWickets: ball.totalWickets,
        oversCompleted: ball.oversCompleted,
        innings: ball.innings,
        target: ball.target,
      });
      if (!enhanced) return;
      await prisma.ball.update({
        where: { id: ball.id },
        data: {
          commentary: enhanced.text,
          commentarySource: 'ai',
          aiLatencyMs: enhanced.latencyMs,
        },
      });
      wsHub.broadcast(ball.matchId, {
        type: 'commentary_update',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary: enhanced.text,
      });
    } catch {
      // keep template commentary
    }
  }
}

export const matchSimulator = new MatchSimulator();
