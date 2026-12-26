export type ExtraType = 'wide' | 'no-ball' | null;

export interface BallRecord {
  id?: number;
  matchId: string;
  seq: number;
  matchCycle: number;
  innings: number;
  over: number; // 1-indexed over number (1..oversLimit)
  ballInOver: number; // legal ball index within over (0..6; 0 if wide/nb before first legal ball)
  legalBall: boolean;
  runs: number; // total runs added on this delivery (bat + extras)
  batRuns: number;
  extraRuns: number;
  extraType: string | null;
  wicket: boolean;
  wicketType: string | null;
  batsman: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  commentary: string;
  totalRuns: number;
  totalWickets: number;
  oversCompleted: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  inningsEnded: boolean;
  matchEnded: boolean;
  winner: string | null;
  timestamp: string | Date;
}

export interface MatchMeta {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  teamAPlayers: string[];
  teamBPlayers: string[];
  oversLimit: number;
  status: string;
  currentCycle: number;
  currentInnings: number;
  lastSeq: number;
  target: number | null;
  winner: string | null;
}

export interface BatsmanStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal: string | null;
  isOnStrike: boolean;
  battingOrder: number;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
  isCurrent: boolean;
}

export interface InningsState {
  battingTeam: string;
  bowlingTeam: string;
  battingPlayers: string[];
  bowlingPlayers: string[];
  totalRuns: number;
  totalWickets: number;
  legalBalls: number;
  oversCompleted: string;
  runRate: number;
  striker: string;
  nonStriker: string;
  nextBatterIndex: number;
  bowler: string;
  lastBowler: string | null;
  currentOver: number; // 1-indexed over currently being bowled (or next over to start)
  ballsInCurrentOver: number; // legal balls bowled in current over (0..5)
  overRuns: Record<number, number>; // 1-indexed over -> total runs including extras
  overLegalBalls: Record<number, number>; // 1-indexed over -> legal balls bowled
  partnershipRuns: number;
  partnershipBalls: number;
  extras: { total: number; wides: number; noBalls: number };
  batsmen: BatsmanStats[];
  bowlers: BowlerStats[];
  ended: boolean;
  endReason: 'all_out' | 'overs_completed' | 'chase_won' | null;
}

export interface ScoreboardView {
  matchId: string;
  title: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  oversLimit: number;
  status: string;
  matchCycle: number;
  innings: number;
  lastSeq: number;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  totalWickets: number;
  legalBalls: number;
  oversCompleted: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  currentOver: number;
  nextPredictionOver: number | null;
  predictionOverOpen: boolean;
  striker: BatsmanStats | null;
  nonStriker: BatsmanStats | null;
  currentBowler: BowlerStats | null;
  batsmen: BatsmanStats[];
  bowlers: BowlerStats[];
  extras: { total: number; wides: number; noBalls: number };
  partnership: { runs: number; balls: number };
  innings1: {
    battingTeam: string;
    totalRuns: number;
    totalWickets: number;
    oversCompleted: string;
  } | null;
  matchEnded: boolean;
  winner: string | null;
  statusText: string;
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const rem = safeBalls % 6;
  return `${completedOvers}.${rem}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  const rr = runs / (legalBalls / 6);
  return Math.round(rr * 100) / 100;
}

export function calculateRequiredRunRate(
  target: number,
  currentRuns: number,
  legalBalls: number,
  oversLimit: number
): number | null {
  const runsRemaining = target - currentRuns;
  if (runsRemaining <= 0) return 0;
  const ballsRemaining = oversLimit * 6 - legalBalls;
  if (ballsRemaining <= 0) return null;
  const rrr = runsRemaining / (ballsRemaining / 6);
  return Math.round(rrr * 100) / 100;
}

export function isInningsComplete(params: {
  totalWickets: number;
  legalBalls: number;
  oversLimit: number;
  target: number | null;
  totalRuns: number;
}): { ended: boolean; reason: 'all_out' | 'overs_completed' | 'chase_won' | null } {
  const { totalWickets, legalBalls, oversLimit, target, totalRuns } = params;
  if (target !== null && totalRuns >= target) {
    return { ended: true, reason: 'chase_won' };
  }
  if (totalWickets >= 10) {
    return { ended: true, reason: 'all_out' };
  }
  if (legalBalls >= oversLimit * 6) {
    return { ended: true, reason: 'overs_completed' };
  }
  return { ended: false, reason: null };
}

export function getTeamsForCycleInnings(
  meta: Pick<MatchMeta, 'teamA' | 'teamB' | 'teamAPlayers' | 'teamBPlayers'>,
  cycle: number,
  innings: number
): {
  battingTeam: string;
  bowlingTeam: string;
  battingPlayers: string[];
  bowlingPlayers: string[];
} {
  // Odd cycles: teamA bats first; even cycles: teamB bats first
  const teamABatsFirst = cycle % 2 === 1;
  const firstBattingIsA = innings === 1 ? teamABatsFirst : !teamABatsFirst;

  if (firstBattingIsA) {
    return {
      battingTeam: meta.teamA,
      bowlingTeam: meta.teamB,
      battingPlayers: meta.teamAPlayers,
      bowlingPlayers: meta.teamBPlayers,
    };
  }
  return {
    battingTeam: meta.teamB,
    bowlingTeam: meta.teamA,
    battingPlayers: meta.teamBPlayers,
    bowlingPlayers: meta.teamAPlayers,
  };
}

export function pickBowlerForOver(
  bowlingPlayers: string[],
  overNumber: number,
  lastBowler: string | null
): string {
  // Use players index 5..10 (all-rounders & specialist bowlers) rotating every over
  const pool = bowlingPlayers.slice(5);
  const candidates = pool.length >= 2 ? pool : bowlingPlayers;
  const idx = (overNumber - 1) % candidates.length;
  let picked = candidates[idx];
  if (lastBowler && picked === lastBowler && candidates.length > 1) {
    picked = candidates[(idx + 1) % candidates.length];
  }
  return picked;
}

export function computeInningsState(
  balls: BallRecord[],
  battingTeam: string,
  bowlingTeam: string,
  battingPlayers: string[],
  bowlingPlayers: string[],
  oversLimit: number,
  target: number | null
): InningsState {
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);

  const batsmenMap = new Map<string, BatsmanStats>();
  let orderCounter = 0;
  const ensureBatsman = (name: string): BatsmanStats => {
    let entry = batsmenMap.get(name);
    if (!entry) {
      orderCounter += 1;
      entry = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: null,
        isOnStrike: false,
        battingOrder: orderCounter,
      };
      batsmenMap.set(name, entry);
    }
    return entry;
  };

  const bowlersMap = new Map<string, BowlerStats>();
  const ensureBowler = (name: string): BowlerStats => {
    let entry = bowlersMap.get(name);
    if (!entry) {
      entry = {
        name,
        legalBalls: 0,
        overs: '0.0',
        runsConceded: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        economy: 0,
        isCurrent: false,
      };
      bowlersMap.set(name, entry);
    }
    return entry;
  };

  let striker = battingPlayers[0] || 'Batter 1';
  let nonStriker = battingPlayers[1] || 'Batter 2';
  let nextBatterIndex = 2;
  ensureBatsman(striker);
  ensureBatsman(nonStriker);

  let totalRuns = 0;
  let totalWickets = 0;
  let legalBalls = 0;
  let partnershipRuns = 0;
  let partnershipBalls = 0;
  let wides = 0;
  let noBalls = 0;
  let lastBowler: string | null = null;
  let activeBowler = pickBowlerForOver(bowlingPlayers, 1, null);

  const overRuns: Record<number, number> = {};
  const overLegalBalls: Record<number, number> = {};

  const pickNextBatter = (excludeA: string, excludeB: string): string => {
    while (nextBatterIndex < battingPlayers.length) {
      const candidate = battingPlayers[nextBatterIndex];
      nextBatterIndex += 1;
      const stats = batsmenMap.get(candidate);
      if (!stats?.isOut && candidate !== excludeA && candidate !== excludeB) {
        return candidate;
      }
    }
    // Fallback scan across full lineup to guarantee we never reuse a dismissed batter
    const fallback = battingPlayers.find((name) => {
      const stats = batsmenMap.get(name);
      return !stats?.isOut && name !== excludeA && name !== excludeB;
    });
    return fallback || excludeA;
  };

  const dismissedSet = new Set<string>();

  for (const ball of ordered) {
    // Only trust ball.batsman if not already dismissed (protects against duplicate race rows)
    const incomingBatter = ball.batsman;
    const batterAlreadyOut = dismissedSet.has(incomingBatter);
    if (!batterAlreadyOut) {
      striker = incomingBatter;
    } else if (dismissedSet.has(striker)) {
      striker = pickNextBatter(nonStriker, incomingBatter);
    }

    if (!dismissedSet.has(ball.nonStriker) && ball.nonStriker !== striker) {
      nonStriker = ball.nonStriker;
    } else if (nonStriker === striker || dismissedSet.has(nonStriker)) {
      nonStriker = pickNextBatter(striker, incomingBatter);
    }

    activeBowler = ball.bowler;

    const bat = ensureBatsman(striker);
    ensureBatsman(nonStriker);
    const bowl = ensureBowler(ball.bowler);

    const isWide = ball.extraType === 'wide';
    const isNoBall = ball.extraType === 'no-ball';
    const batRuns = ball.batRuns ?? (isWide ? 0 : isNoBall ? Math.max(0, ball.runs - 1) : ball.runs);
    const extraRuns = ball.extraRuns ?? (isWide ? ball.runs : isNoBall ? 1 : 0);

    totalRuns += ball.runs;
    overRuns[ball.over] = (overRuns[ball.over] || 0) + ball.runs;

    bat.runs += batRuns;
    if (batRuns === 4) bat.fours += 1;
    if (batRuns === 6) bat.sixes += 1;

    bowl.runsConceded += ball.runs;
    if (isWide) {
      wides += extraRuns;
      bowl.wides += 1;
    } else if (isNoBall) {
      noBalls += extraRuns;
      bowl.noBalls += 1;
    }

    partnershipRuns += ball.runs;

    if (ball.legalBall) {
      legalBalls += 1;
      overLegalBalls[ball.over] = (overLegalBalls[ball.over] || 0) + 1;
      bat.balls += 1;
      bowl.legalBalls += 1;
      partnershipBalls += 1;
    }

    if (ball.wicket && !batterAlreadyOut) {
      dismissedSet.add(striker);
      totalWickets = dismissedSet.size;
      bat.isOut = true;
      bat.dismissal = `${ball.wicketType || 'out'} b ${ball.bowler}`;
      bowl.wickets += 1;
      partnershipRuns = 0;
      partnershipBalls = 0;

      if (totalWickets < 10) {
        striker = pickNextBatter(nonStriker, striker);
        ensureBatsman(striker);
      }
    } else if (!ball.wicket) {
      // Rotate strike on odd bat runs (1 or 3)
      if (batRuns % 2 === 1) {
        const tmp = striker;
        striker = nonStriker;
        nonStriker = tmp;
      }
    }

    // End of over rotation after 6th legal ball
    if (ball.legalBall && legalBalls % 6 === 0) {
      const tmp = striker;
      striker = nonStriker;
      nonStriker = tmp;
      lastBowler = activeBowler;
      const nextOver = Math.floor(legalBalls / 6) + 1;
      activeBowler = pickBowlerForOver(bowlingPlayers, nextOver, lastBowler);
    }
  }

  for (const b of batsmenMap.values()) {
    b.strikeRate = b.balls > 0 ? Math.round((b.runs / b.balls) * 10000) / 100 : 0;
    b.isOnStrike = !b.isOut && b.name === striker;
  }

  for (const bw of bowlersMap.values()) {
    bw.overs = formatOvers(bw.legalBalls);
    bw.economy = calculateRunRate(bw.runsConceded, bw.legalBalls);
    bw.isCurrent = bw.name === activeBowler;
  }

  const endCheck = isInningsComplete({
    totalWickets,
    legalBalls,
    oversLimit,
    target,
    totalRuns,
  });

  const ballsInCurrentOver = legalBalls % 6;
  const currentOver = Math.min(oversLimit, Math.floor(legalBalls / 6) + 1);

  return {
    battingTeam,
    bowlingTeam,
    battingPlayers,
    bowlingPlayers,
    totalRuns,
    totalWickets,
    legalBalls,
    oversCompleted: formatOvers(legalBalls),
    runRate: calculateRunRate(totalRuns, legalBalls),
    striker,
    nonStriker,
    nextBatterIndex,
    bowler: activeBowler,
    lastBowler,
    currentOver,
    ballsInCurrentOver,
    overRuns,
    overLegalBalls,
    partnershipRuns,
    partnershipBalls,
    extras: {
      total: wides + noBalls,
      wides,
      noBalls,
    },
    batsmen: Array.from(batsmenMap.values()).sort((a, b) => a.battingOrder - b.battingOrder),
    bowlers: Array.from(bowlersMap.values()),
    ended: endCheck.ended,
    endReason: endCheck.reason,
  };
}

export function deriveScoreboard(meta: MatchMeta, cycleBalls: BallRecord[]): ScoreboardView {
  const ordered = [...cycleBalls].sort((a, b) => a.seq - b.seq);
  const inn1Balls = ordered.filter((b) => b.innings === 1);
  const inn2Balls = ordered.filter((b) => b.innings === 2);

  const inn1Teams = getTeamsForCycleInnings(meta, meta.currentCycle, 1);
  const inn1State = computeInningsState(
    inn1Balls,
    inn1Teams.battingTeam,
    inn1Teams.bowlingTeam,
    inn1Teams.battingPlayers,
    inn1Teams.bowlingPlayers,
    meta.oversLimit,
    null
  );

  const activeInnings = meta.currentInnings === 2 || inn2Balls.length > 0 ? 2 : 1;
  const target = activeInnings === 2 ? inn1State.totalRuns + 1 : null;

  let activeState = inn1State;
  let winner: string | null = null;
  let matchEnded = false;

  if (activeInnings === 2) {
    const inn2Teams = getTeamsForCycleInnings(meta, meta.currentCycle, 2);
    activeState = computeInningsState(
      inn2Balls,
      inn2Teams.battingTeam,
      inn2Teams.bowlingTeam,
      inn2Teams.battingPlayers,
      inn2Teams.bowlingPlayers,
      meta.oversLimit,
      target
    );

    if (activeState.ended) {
      matchEnded = true;
      if (activeState.endReason === 'chase_won') {
        winner = activeState.battingTeam;
      } else if (activeState.totalRuns === (target ?? 0) - 1) {
        winner = 'Tie';
      } else {
        winner = inn1State.battingTeam;
      }
    }
  }

  const requiredRunRate =
    activeInnings === 2 && target !== null
      ? calculateRequiredRunRate(target, activeState.totalRuns, activeState.legalBalls, meta.oversLimit)
      : null;
  const runsNeeded =
    activeInnings === 2 && target !== null ? Math.max(0, target - activeState.totalRuns) : null;
  const ballsRemaining =
    activeInnings === 2 ? Math.max(0, meta.oversLimit * 6 - activeState.legalBalls) : null;

  let statusText = '';
  if (matchEnded) {
    if (winner === 'Tie') {
      statusText = 'Match tied!';
    } else if (activeState.endReason === 'chase_won') {
      statusText = `${winner} won by ${10 - activeState.totalWickets} wickets`;
    } else {
      const margin = Math.max(0, inn1State.totalRuns - activeState.totalRuns);
      statusText = `${winner} won by ${margin} runs`;
    }
  } else if (activeInnings === 2 && target !== null && runsNeeded !== null && ballsRemaining !== null) {
    statusText = `${activeState.battingTeam} need ${runsNeeded} runs in ${ballsRemaining} balls`;
  } else if (activeState.ended) {
    statusText = `Innings break · Target ${activeState.totalRuns + 1}`;
  } else if (activeState.legalBalls === 0 && ordered.length === 0) {
    statusText = 'Match about to begin';
  } else {
    statusText = `1st Innings · ${activeState.battingTeam} batting`;
  }

  const striker = activeState.batsmen.find((b) => !b.isOut && b.name === activeState.striker) || null;
  const nonStriker = activeState.batsmen.find((b) => !b.isOut && b.name === activeState.nonStriker) || null;
  const currentBowler = activeState.bowlers.find((b) => b.name === activeState.bowler) || null;

  // Next over that has NOT started yet (0 legal balls bowled in that over)
  let nextPredictionOver: number | null = null;
  let predictionOverOpen = false;
  if (!matchEnded && !activeState.ended) {
    const candidate = activeState.ballsInCurrentOver === 0 ? activeState.currentOver : activeState.currentOver + 1;
    if (candidate <= meta.oversLimit) {
      nextPredictionOver = candidate;
      predictionOverOpen = true;
    }
  }

  return {
    matchId: meta.id,
    title: meta.title,
    teamA: meta.teamA,
    teamB: meta.teamB,
    teamAShort: meta.teamAShort,
    teamBShort: meta.teamBShort,
    oversLimit: meta.oversLimit,
    status: meta.status,
    matchCycle: meta.currentCycle,
    innings: activeInnings,
    lastSeq: meta.lastSeq,
    battingTeam: activeState.battingTeam,
    bowlingTeam: activeState.bowlingTeam,
    totalRuns: activeState.totalRuns,
    totalWickets: activeState.totalWickets,
    legalBalls: activeState.legalBalls,
    oversCompleted: activeState.oversCompleted,
    runRate: activeState.runRate,
    target,
    requiredRunRate,
    runsNeeded,
    ballsRemaining,
    currentOver: activeState.currentOver,
    nextPredictionOver,
    predictionOverOpen,
    striker,
    nonStriker,
    currentBowler,
    batsmen: activeState.batsmen,
    bowlers: activeState.bowlers,
    extras: activeState.extras,
    partnership: { runs: activeState.partnershipRuns, balls: activeState.partnershipBalls },
    innings1:
      activeInnings === 2 || inn1Balls.length > 0
        ? {
            battingTeam: inn1State.battingTeam,
            totalRuns: inn1State.totalRuns,
            totalWickets: inn1State.totalWickets,
            oversCompleted: inn1State.oversCompleted,
          }
        : null,
    matchEnded,
    winner,
    statusText,
  };
}

export function parsePlayers(jsonStr: string): string[] {
  try {
    const parsed = JSON.parse(jsonStr);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // ignore malformed json
  }
  return [];
}

export function toMatchMeta(match: {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  teamAPlayers: string;
  teamBPlayers: string;
  oversLimit: number;
  status: string;
  currentCycle: number;
  currentInnings: number;
  lastSeq: number;
  target: number | null;
  winner: string | null;
}): MatchMeta {
  return {
    id: match.id,
    title: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    teamAShort: match.teamAShort,
    teamBShort: match.teamBShort,
    teamAPlayers: parsePlayers(match.teamAPlayers),
    teamBPlayers: parsePlayers(match.teamBPlayers),
    oversLimit: match.oversLimit,
    status: match.status,
    currentCycle: match.currentCycle,
    currentInnings: match.currentInnings,
    lastSeq: match.lastSeq,
    target: match.target,
    winner: match.winner,
  };
}
