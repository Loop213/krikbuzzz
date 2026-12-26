import { Prisma } from '@prisma/client';
import { prisma, isPostgresDatabase } from '../db/prisma.js';
import {
  computeBackoffMs,
  getPrismaErrorCode,
  isTransientDbError,
  isUncertainCommitError,
  sanitizeDbErrorMessage,
  sleep,
} from '../db/dbUtils.js';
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
import { invalidateChatCache, invalidateLeaderboardCache, invalidateMatchCache } from './cache.js';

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
  generation: number; // incremented on pause/stop/restart to cancel stale timer chains
  inFlight: Promise<unknown> | null;
  aiInFlight: boolean;
  lastBallAt: string | null;
  lastBroadcastSeq: number;
  skippedTicks: number;
  consecutiveFailures: number;
  lastDurationMs: number;
  lastTxDurationMs: number;
  lastBroadcastDurationMs: number;
}

class MatchSimulator {
  private handles = new Map<string, SimulatorHandle>();
  private cachedSystemUserId: string | null = null;

  private getOrCreateHandle(matchId: string): SimulatorHandle {
    let h = this.handles.get(matchId);
    if (!h) {
      h = {
        timer: null,
        intervalMs: env.simulatorIntervalMs,
        running: false,
        generation: 0,
        inFlight: null,
        aiInFlight: false,
        lastBallAt: null,
        lastBroadcastSeq: -1,
        skippedTicks: 0,
        consecutiveFailures: 0,
        lastDurationMs: 0,
        lastTxDurationMs: 0,
        lastBroadcastDurationMs: 0,
      };
      this.handles.set(matchId, h);
    }
    return h;
  }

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

  private async emitSystemMessage(matchId: string, text: string, matchCycle: number): Promise<void> {
    try {
      const systemUserId = await this.getSystemUserId();
      if (!systemUserId) return;
      const saved = await prisma.chatMessage.create({
        data: {
          matchId,
          matchCycle,
          userId: systemUserId,
          userName: 'Match Centre',
          text,
          isSystem: true,
          moderationStatus: 'approved',
        },
      });
      invalidateChatCache(matchId);
      wsHub.broadcast(matchId, {
        type: 'system',
        id: saved.id,
        matchId: saved.matchId,
        text: saved.text,
        isSystem: true,
        createdAt: saved.createdAt.toISOString(),
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'simulator_system_msg_error',
          matchId,
          error: sanitizeDbErrorMessage(err),
        })
      );
    }
  }

  private logPerf(payload: Record<string, unknown>, forceLog = false): void {
    if (forceLog || env.simulatorLogPerf) {
      console.log(JSON.stringify(payload));
    }
  }

  private scheduleNextTick(matchId: string, generation: number, delayMs: number): void {
    const handle = this.handles.get(matchId);
    if (!handle || !handle.running || handle.generation !== generation) return;

    if (handle.timer) {
      clearTimeout(handle.timer);
      handle.timer = null;
    }

    handle.timer = setTimeout(() => {
      handle.timer = null;
      void this.runScheduledTick(matchId, generation);
    }, Math.max(0, Math.floor(delayMs)));
    handle.timer.unref?.();
  }

  private async runScheduledTick(matchId: string, generation: number): Promise<void> {
    const handle = this.getOrCreateHandle(matchId);
    if (!handle.running || handle.generation !== generation) return;

    // Never pile up overlapping ticks — skip if previous ball is still in flight
    if (handle.inFlight) {
      handle.skippedTicks += 1;
      this.logPerf(
        {
          event: 'simulator_tick_skipped',
          matchId,
          skippedTicks: handle.skippedTicks,
          reason: 'previous_tick_in_flight',
        },
        true
      );
      this.scheduleNextTick(matchId, generation, handle.intervalMs);
      return;
    }

    const tickStart = Date.now();
    try {
      await this.bowlNextBall(matchId);
      handle.consecutiveFailures = 0;
    } catch (err) {
      handle.consecutiveFailures += 1;
      const code = getPrismaErrorCode(err);
      const backoffMs = Math.min(15_000, computeBackoffMs(handle.consecutiveFailures, handle.intervalMs, 15_000));
      console.error(
        JSON.stringify({
          event: 'simulator_tick_error',
          matchId,
          errorCode: code,
          consecutiveFailures: handle.consecutiveFailures,
          nextDelayMs: backoffMs,
          error: sanitizeDbErrorMessage(err),
        })
      );
      this.scheduleNextTick(matchId, generation, backoffMs);
      return;
    }

    const elapsedMs = Date.now() - tickStart;
    const nextDelayMs = Math.max(0, handle.intervalMs - elapsedMs);
    this.scheduleNextTick(matchId, generation, nextDelayMs);
  }

  start(matchId: string, intervalMs?: number): { running: boolean; intervalMs: number } {
    const handle = this.getOrCreateHandle(matchId);
    if (intervalMs && Number.isFinite(intervalMs)) {
      handle.intervalMs = Math.max(250, Math.min(60_000, Math.floor(intervalMs)));
    }
    if (handle.timer) {
      clearTimeout(handle.timer);
      handle.timer = null;
    }

    handle.generation += 1;
    handle.running = true;
    handle.consecutiveFailures = 0;

    this.scheduleNextTick(matchId, handle.generation, handle.intervalMs);

    void prisma.match
      .update({ where: { id: matchId }, data: { status: 'live', intervalMs: handle.intervalMs } })
      .catch(() => {});

    return { running: true, intervalMs: handle.intervalMs };
  }

  pause(matchId: string): { running: boolean; intervalMs: number } {
    const handle = this.getOrCreateHandle(matchId);
    handle.generation += 1;
    if (handle.timer) {
      clearTimeout(handle.timer);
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
    const clamped = Math.max(250, Math.min(60_000, Math.floor(intervalMs)));
    handle.intervalMs = clamped;
    void prisma.match.update({ where: { id: matchId }, data: { intervalMs: clamped } }).catch(() => {});
    if (handle.running) {
      return this.start(matchId, clamped);
    }
    return { running: false, intervalMs: clamped };
  }

  getStatus(matchId: string): {
    running: boolean;
    intervalMs: number;
    lastBallAt: string | null;
    skippedTicks: number;
    consecutiveFailures: number;
    lastDurationMs: number;
    lastTxDurationMs: number;
    lastBroadcastDurationMs: number;
  } {
    const handle = this.handles.get(matchId);
    return {
      running: handle?.running ?? false,
      intervalMs: handle?.intervalMs ?? env.simulatorIntervalMs,
      lastBallAt: handle?.lastBallAt ?? null,
      skippedTicks: handle?.skippedTicks ?? 0,
      consecutiveFailures: handle?.consecutiveFailures ?? 0,
      lastDurationMs: handle?.lastDurationMs ?? 0,
      lastTxDurationMs: handle?.lastTxDurationMs ?? 0,
      lastBroadcastDurationMs: handle?.lastBroadcastDurationMs ?? 0,
    };
  }

  stopAll(): void {
    for (const handle of this.handles.values()) {
      handle.generation += 1;
      if (handle.timer) {
        clearTimeout(handle.timer);
        handle.timer = null;
      }
      handle.running = false;
    }
  }

  /**
   * Executes one ball delivery under a per-match lock (always released in try/finally).
   * Manual/test calls wait cleanly for any active delivery; scheduled ticks skip instead of piling up.
   */
  async bowlNextBall(matchId: string, forcedOutcome?: BallOutcome): Promise<BallRecord> {
    const handle = this.getOrCreateHandle(matchId);
    const previous = handle.inFlight ?? Promise.resolve();

    const task = previous
      .catch(() => {})
      .then(() => this.executeBallWithRecovery(matchId, forcedOutcome));

    handle.inFlight = task;
    try {
      return await task;
    } finally {
      if (handle.inFlight === task) {
        handle.inFlight = null;
      }
    }
  }

  private async executeBallWithRecovery(matchId: string, forcedOutcome?: BallOutcome): Promise<BallRecord> {
    const handle = this.getOrCreateHandle(matchId);
    const totalStart = Date.now();
    let retries = 0;
    const maxRetries = env.prismaMaxRetries;

    while (true) {
      let queryCount = 0;
      const readStart = Date.now();

      try {
        const match = await prisma.match.findUnique({ where: { id: matchId } });
        queryCount += 1;
        if (!match) {
          throw new Error(`Match '${matchId}' not found`);
        }

        const expectedLastSeq = match.lastSeq;
        const meta = toMatchMeta(match);
        let activeCycle = match.currentCycle;
        let activeInnings = match.currentInnings;
        let target = match.target;
        let appliedPendingTeamConfig = false;
        let nextTeamA = match.teamA;
        let nextTeamAShort = match.teamAShort;
        let nextTeamAColor = match.teamAColor;
        let nextTeamAPlayers = match.teamAPlayers;
        let nextTeamB = match.teamB;
        let nextTeamBShort = match.teamBShort;
        let nextTeamBColor = match.teamBColor;
        let nextTeamBPlayers = match.teamBPlayers;

        // Fetch ONLY minimal fields needed for state calculation (cuts network payload dramatically)
        let cycleBalls = (await prisma.ball.findMany({
          where: { matchId, matchCycle: activeCycle },
          orderBy: { seq: 'asc' },
          select: {
            id: true,
            matchId: true,
            seq: true,
            matchCycle: true,
            innings: true,
            over: true,
            ballInOver: true,
            legalBall: true,
            runs: true,
            batRuns: true,
            extraRuns: true,
            extraType: true,
            wicket: true,
            wicketType: true,
            batsman: true,
            nonStriker: true,
            bowler: true,
            battingTeam: true,
            bowlingTeam: true,
            totalRuns: true,
            totalWickets: true,
            oversCompleted: true,
            inningsEnded: true,
            matchEnded: true,
            winner: true,
          },
        })) as unknown as BallRecord[];
        queryCount += 1;

        const readDurationMs = Date.now() - readStart;

        const lastBallInCycle = cycleBalls[cycleBalls.length - 1];
        if (lastBallInCycle?.matchEnded) {
          activeCycle += 1;
          activeInnings = 1;
          target = null;
          cycleBalls = [];

          // Apply queued Team/Player config ONLY at the start of a new cycle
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
                nextTeamA = cfg.teamA;
              }
              if (cfg.teamAShort) {
                meta.teamAShort = cfg.teamAShort;
                nextTeamAShort = cfg.teamAShort;
              }
              if (cfg.teamAColor) nextTeamAColor = cfg.teamAColor;
              if (Array.isArray(cfg.teamAPlayers) && cfg.teamAPlayers.length >= 2) {
                meta.teamAPlayers = cfg.teamAPlayers;
                nextTeamAPlayers = JSON.stringify(cfg.teamAPlayers);
              }
              if (cfg.teamB) {
                meta.teamB = cfg.teamB;
                nextTeamB = cfg.teamB;
              }
              if (cfg.teamBShort) {
                meta.teamBShort = cfg.teamBShort;
                nextTeamBShort = cfg.teamBShort;
              }
              if (cfg.teamBColor) nextTeamBColor = cfg.teamBColor;
              if (Array.isArray(cfg.teamBPlayers) && cfg.teamBPlayers.length >= 2) {
                meta.teamBPlayers = cfg.teamBPlayers;
                nextTeamBPlayers = JSON.stringify(cfg.teamBPlayers);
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

        const ballPayload = {
          matchId,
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
        };

        const txStart = Date.now();
        const usePgCte = isPostgresDatabase();
        let savedBall: BallRecord & { id: number; timestamp: Date } | null = null;
        let txMode: 'pg_cte' | 'tx_interactive' | 'recovered_commit' = usePgCte ? 'pg_cte' : 'tx_interactive';

        try {
          if (usePgCte) {
            // Single atomic PostgreSQL round-trip: zero open interactive tx across Neon PgBouncer!
            // Optimistic concurrency check (lastSeq = expectedLastSeq) also makes multi-instance deploys safe.
            const rows = await prisma.$queryRaw<Array<BallRecord & { id: number; timestamp: Date }>>(
              Prisma.sql`
                WITH updated_match AS (
                  UPDATE "Match"
                  SET
                    "lastSeq" = "lastSeq" + 1,
                    "currentCycle" = ${activeCycle},
                    "currentInnings" = ${activeInnings},
                    "target" = ${activeInnings === 2 ? target : null},
                    "winner" = ${matchEnded ? winner : null},
                    "teamA" = ${nextTeamA},
                    "teamAShort" = ${nextTeamAShort},
                    "teamAColor" = ${nextTeamAColor},
                    "teamAPlayers" = ${nextTeamAPlayers},
                    "teamB" = ${nextTeamB},
                    "teamBShort" = ${nextTeamBShort},
                    "teamBColor" = ${nextTeamBColor},
                    "teamBPlayers" = ${nextTeamBPlayers},
                    "pendingTeamConfig" = ${appliedPendingTeamConfig ? null : match.pendingTeamConfig},
                    "updatedAt" = NOW()
                  WHERE "id" = ${matchId} AND "lastSeq" = ${expectedLastSeq}
                  RETURNING "lastSeq"
                )
                INSERT INTO "Ball" (
                  "matchId", "seq", "matchCycle", "innings", "over", "ballInOver",
                  "legalBall", "runs", "batRuns", "extraRuns", "extraType",
                  "wicket", "wicketType", "batsman", "nonStriker", "bowler",
                  "battingTeam", "bowlingTeam", "commentary", "commentarySource",
                  "totalRuns", "totalWickets", "oversCompleted", "runRate",
                  "target", "requiredRunRate", "inningsEnded", "matchEnded", "winner", "timestamp"
                )
                SELECT
                  ${ballPayload.matchId}, updated_match."lastSeq", ${ballPayload.matchCycle},
                  ${ballPayload.innings}, ${ballPayload.over}, ${ballPayload.ballInOver},
                  ${ballPayload.legalBall}, ${ballPayload.runs}, ${ballPayload.batRuns},
                  ${ballPayload.extraRuns}, ${ballPayload.extraType},
                  ${ballPayload.wicket}, ${ballPayload.wicketType}, ${ballPayload.batsman},
                  ${ballPayload.nonStriker}, ${ballPayload.bowler}, ${ballPayload.battingTeam},
                  ${ballPayload.bowlingTeam}, ${ballPayload.commentary}, ${ballPayload.commentarySource},
                  ${ballPayload.totalRuns}, ${ballPayload.totalWickets}, ${ballPayload.oversCompleted},
                  ${ballPayload.runRate}, ${ballPayload.target}, ${ballPayload.requiredRunRate},
                  ${ballPayload.inningsEnded}, ${ballPayload.matchEnded}, ${ballPayload.winner}, NOW()
                FROM updated_match
                RETURNING *;
              `
            );
            queryCount += 1;
            savedBall = rows[0] ?? null;

            if (!savedBall) {
              // Concurrent writer incremented lastSeq between our read and CTE update -> safe retry with fresh state
              throw Object.assign(new Error('Concurrent match sequence advance detected; retrying'), {
                code: 'P2034',
              });
            }
          } else {
            // SQLite test fallback: short atomic interactive tx with optimistic lastSeq check & env-configured timeouts
            savedBall = await prisma.$transaction(
              async (tx) => {
                const upd = await tx.match.updateMany({
                  where: { id: matchId, lastSeq: expectedLastSeq },
                  data: {
                    lastSeq: { increment: 1 },
                    currentCycle: activeCycle,
                    currentInnings: activeInnings,
                    target: activeInnings === 2 ? target : null,
                    winner: matchEnded ? winner : null,
                    teamA: nextTeamA,
                    teamAShort: nextTeamAShort,
                    teamAColor: nextTeamAColor,
                    teamAPlayers: nextTeamAPlayers,
                    teamB: nextTeamB,
                    teamBShort: nextTeamBShort,
                    teamBColor: nextTeamBColor,
                    teamBPlayers: nextTeamBPlayers,
                    ...(appliedPendingTeamConfig ? { pendingTeamConfig: null } : {}),
                  },
                });
                if (upd.count !== 1) {
                  throw Object.assign(new Error('Concurrent match sequence advance detected; retrying'), {
                    code: 'P2034',
                  });
                }

                return tx.ball.create({
                  data: {
                    ...ballPayload,
                    seq: expectedLastSeq + 1,
                  },
                });
              },
              {
                maxWait: env.prismaTxMaxWaitMs,
                timeout: env.prismaTxTimeoutMs,
              }
            );
            queryCount += 2;
          }
        } catch (txErr) {
          // Verify whether an uncertain commit (e.g. P2028 or dropped socket) actually succeeded on DB
          if (isUncertainCommitError(txErr)) {
            try {
              const maybeCommitted = await prisma.ball.findUnique({
                where: { matchId_seq: { matchId, seq: expectedLastSeq + 1 } },
              });
              queryCount += 1;
              if (
                maybeCommitted &&
                maybeCommitted.matchCycle === activeCycle &&
                maybeCommitted.innings === activeInnings &&
                maybeCommitted.over === overNumber &&
                maybeCommitted.ballInOver === ballInOver
              ) {
                savedBall = maybeCommitted;
                txMode = 'recovered_commit';
              } else {
                throw txErr;
              }
            } catch {
              throw txErr;
            }
          } else {
            throw txErr;
          }
        }

        const txDurationMs = Date.now() - txStart;
        handle.lastBallAt = savedBall.timestamp.toISOString();
        invalidateMatchCache(matchId);

        // Broadcast ONLY after commit, with idempotent seq dedupe guard
        const broadcastStart = Date.now();
        if (savedBall.seq > handle.lastBroadcastSeq) {
          handle.lastBroadcastSeq = savedBall.seq;
          wsHub.broadcastBall(matchId, savedBall);
        }
        const broadcastDurationMs = Date.now() - broadcastStart;

        const overCompleted = outcome.legalBall && ballInOver === 6;
        const inningsBallsAfter = inningsEnded ? [...inningsBalls, savedBall] : [];

        // Compute batsman milestone (50 / 100) before emitting system messages
        const prevBatterRuns = inningsBalls
          .filter((b) => b.batsman === savedBall!.batsman)
          .reduce((sum, b) => sum + b.batRuns, 0);
        const nextBatterRuns = prevBatterRuns + savedBall.batRuns;

        if (savedBall.wicket) {
          void this.emitSystemMessage(
            matchId,
            `WICKET! ${savedBall.batsman} is out (${savedBall.wicketType || 'out'}) off ${savedBall.bowler}. Score: ${savedBall.totalRuns}/${savedBall.totalWickets} (${savedBall.oversCompleted} ov).`,
            savedBall.matchCycle
          );
        } else if (prevBatterRuns < 100 && nextBatterRuns >= 100) {
          void this.emitSystemMessage(
            matchId,
            `CENTURY! ${savedBall.batsman} reaches 100 runs for ${savedBall.battingTeam}!`,
            savedBall.matchCycle
          );
        } else if (prevBatterRuns < 50 && nextBatterRuns >= 50) {
          void this.emitSystemMessage(
            matchId,
            `FIFTY! ${savedBall.batsman} brings up a half-century (50+) for ${savedBall.battingTeam}!`,
            savedBall.matchCycle
          );
        }

        if (savedBall.matchEnded) {
          void this.emitSystemMessage(
            matchId,
            savedBall.winner === 'Tie'
              ? `Match Result: Scores level — Match tied!`
              : `Match Result: ${savedBall.winner} wins!`,
            savedBall.matchCycle
          );
        } else if (savedBall.inningsEnded && savedBall.innings === 1) {
          void this.emitSystemMessage(
            matchId,
            `Innings Break: ${savedBall.battingTeam} finish on ${savedBall.totalRuns}/${savedBall.totalWickets} (${savedBall.oversCompleted} ov). Target is ${savedBall.totalRuns + 1}.`,
            savedBall.matchCycle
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

        const totalDurationMs = Date.now() - totalStart;
        handle.lastDurationMs = totalDurationMs;
        handle.lastTxDurationMs = txDurationMs;
        handle.lastBroadcastDurationMs = broadcastDurationMs;

        this.logPerf({
          event: 'simulator_ball_committed',
          matchId,
          seq: savedBall.seq,
          ballId: `${savedBall.innings}.${savedBall.over}.${savedBall.ballInOver}`,
          txMode,
          totalDurationMs,
          readDurationMs,
          txDurationMs,
          broadcastDurationMs,
          queryCount,
          retries,
          skippedTicks: handle.skippedTicks,
        }, totalDurationMs >= 2000 || retries > 0 || txMode === 'recovered_commit');

        return savedBall;
      } catch (err) {
        const code = getPrismaErrorCode(err);
        if (retries < maxRetries && isTransientDbError(err)) {
          retries += 1;
          const delayMs = computeBackoffMs(retries, 250, 4000);
          console.warn(
            JSON.stringify({
              event: 'simulator_ball_retry',
              matchId,
              attempt: retries,
              maxRetries,
              delayMs,
              errorCode: code,
              error: sanitizeDbErrorMessage(err),
            })
          );
          await sleep(delayMs);
          continue;
        }
        throw err;
      }
    }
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
        invalidateLeaderboardCache(matchId);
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
          `Over ${over} (Inn ${innings}) settled: ${outcome.actualRuns} runs (bucket ${outcome.actualBucket}). ${outcome.scoredCount} prediction(s) scored.`,
          matchCycle
        );
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'simulator_prediction_scoring_error',
          matchId,
          innings,
          over,
          errorCode: getPrismaErrorCode(err),
          error: sanitizeDbErrorMessage(err),
        })
      );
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
      console.error(
        JSON.stringify({
          event: 'simulator_innings_summary_error',
          matchId: ball.matchId,
          error: sanitizeDbErrorMessage(err),
        })
      );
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
    const handle = this.getOrCreateHandle(ball.matchId);
    // Avoid piling up slow Gemini calls — at most 1 commentary enhancement in flight per match
    if (handle.aiInFlight) return;
    handle.aiInFlight = true;
    const aiStart = Date.now();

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

      // Conditional update prevents duplicate AI commentary writes
      const upd = await prisma.ball.updateMany({
        where: { id: ball.id, commentarySource: 'template' },
        data: {
          commentary: enhanced.text,
          commentarySource: 'ai',
          aiLatencyMs: enhanced.latencyMs,
        },
      });
      if (upd.count === 1) {
        wsHub.broadcast(ball.matchId, {
          type: 'commentary_update',
          matchId: ball.matchId,
          seq: ball.seq,
          commentary: enhanced.text,
        });
      }
      this.logPerf({
        event: 'simulator_ai_commentary',
        matchId: ball.matchId,
        seq: ball.seq,
        aiDurationMs: enhanced.latencyMs,
        totalAiPathMs: Date.now() - aiStart,
        updated: upd.count === 1,
      });
    } catch (err) {
      this.logPerf({
        event: 'simulator_ai_commentary_fallback',
        matchId: ball.matchId,
        seq: ball.seq,
        aiDurationMs: Date.now() - aiStart,
        error: sanitizeDbErrorMessage(err),
      });
    } finally {
      handle.aiInFlight = false;
    }
  }
}

export const matchSimulator = new MatchSimulator();
