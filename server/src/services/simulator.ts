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

export function rollBallOutcome(rng: () => number = Math.random): BallOutcome {
  const r = rng();
  // Realistic T20 weighted probabilities summing to 1.00
  if (r < 0.28) return { kind: 'dot', legalBall: true, runs: 0, batRuns: 0, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.56) return { kind: '1', legalBall: true, runs: 1, batRuns: 1, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.68) return { kind: '2', legalBall: true, runs: 2, batRuns: 2, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.71) return { kind: '3', legalBall: true, runs: 3, batRuns: 3, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.83) return { kind: '4', legalBall: true, runs: 4, batRuns: 4, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.89) return { kind: '6', legalBall: true, runs: 6, batRuns: 6, extraRuns: 0, extraType: null, wicket: false, wicketType: null };
  if (r < 0.94) {
    const wt = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length) % WICKET_TYPES.length];
    return { kind: 'wicket', legalBall: true, runs: 0, batRuns: 0, extraRuns: 0, extraType: null, wicket: true, wicketType: wt };
  }
  if (r < 0.975) return { kind: 'wide', legalBall: false, runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', wicket: false, wicketType: null };
  // No-ball: 1 extra + occasional bat runs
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

interface SimulatorHandle {
  timer: NodeJS.Timeout | null;
  intervalMs: number;
  running: boolean;
  inFlight: Promise<unknown> | null;
}

class MatchSimulator {
  private handles = new Map<string, SimulatorHandle>();

  private getOrCreateHandle(matchId: string): SimulatorHandle {
    let h = this.handles.get(matchId);
    if (!h) {
      h = {
        timer: null,
        intervalMs: env.simulatorIntervalMs,
        running: false,
        inFlight: null,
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
      .update({ where: { id: matchId }, data: { status: 'live' } })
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
    if (handle.running) {
      return this.start(matchId, clamped);
    }
    return { running: false, intervalMs: clamped };
  }

  getStatus(matchId: string): { running: boolean; intervalMs: number } {
    const handle = this.handles.get(matchId);
    return {
      running: handle?.running ?? false,
      intervalMs: handle?.intervalMs ?? env.simulatorIntervalMs,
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

  /**
   * Serialized per match so concurrent timers or manual admin triggers
   * never interleave state or produce duplicate/gapped seq values.
   */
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
    // (per-match serialization is already guaranteed by handle.inFlight)
    // so cross-region Neon latency never hits Prisma's 5s transaction timeout (P2028).
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) {
      throw new Error(`Match '${matchId}' not found`);
    }

    const meta = toMatchMeta(match);
    let activeCycle = match.currentCycle;
    let activeInnings = match.currentInnings;
    let target = match.target;

    // Load balls for the current cycle
    let cycleBalls = (await prisma.ball.findMany({
      where: { matchId, matchCycle: activeCycle },
      orderBy: { seq: 'asc' },
    })) as BallRecord[];

    // Check if previous ball ended the innings or match — seamlessly transition on next ball!
    const lastBallInCycle = cycleBalls[cycleBalls.length - 1];
    if (lastBallInCycle?.matchEnded) {
      // Start a brand-new cycle (seq NEVER resets!)
      activeCycle += 1;
      activeInnings = 1;
      target = null;
      cycleBalls = [];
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

    // Roll ball outcome
    const outcome = forcedOutcome ?? rollBallOutcome();

    const newTotalRuns = state.totalRuns + outcome.runs;
    const newTotalWickets = state.totalWickets + (outcome.wicket ? 1 : 0);
    const newLegalBalls = state.legalBalls + (outcome.legalBall ? 1 : 0);
    const oversCompleted = formatOvers(newLegalBalls);
    const runRate = calculateRunRate(newTotalRuns, newLegalBalls);

    const overNumber = Math.floor(state.legalBalls / 6) + 1;
    const ballInOver = outcome.legalBall
      ? (state.legalBalls % 6) + 1
      : state.legalBalls % 6;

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

    // Keep the DB transaction minimal (only the 2 atomic writes) with generous cross-region timeout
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

    const overCompleted = outcome.legalBall && ballInOver === 6;
    const inningsBallsAfter = inningsEnded ? [...inningsBalls, savedBall as BallRecord] : [];

    // 1. Broadcast IMMEDIATELY after DB persistence (<1s fan-out, never waits for AI!)
    wsHub.broadcastBall(matchId, savedBall);

    // 2. If over completed OR innings ended, score predictions idempotently & push leaderboard
    if (overCompleted || savedBall.inningsEnded) {
      void this.handleOverScoring(matchId, savedBall.matchCycle, savedBall.innings, savedBall.over);
    }

    // 3. If innings ended, persist & broadcast innings summary (G2)
    if (savedBall.inningsEnded) {
      void this.handleInningsSummary(savedBall, inningsBallsAfter);
    }

    // 4. Optional async AI commentary enhancement — NEVER blocks the live feed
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
        data: { commentary: enhanced },
      });
      wsHub.broadcast(ball.matchId, {
        type: 'commentary_update',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary: enhanced,
      });
    } catch {
      // Keep template commentary if AI fails or times out
    }
  }
}

export const matchSimulator = new MatchSimulator();
