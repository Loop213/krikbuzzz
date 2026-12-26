import { describe, it, expect } from 'vitest';
import {
  calculateRequiredRunRate,
  calculateRunRate,
  computeInningsState,
  deriveScoreboard,
  formatOvers,
  isInningsComplete,
  type BallRecord,
  type MatchMeta,
} from '../../src/services/scorecard.js';
import { buildTemplateCommentary } from '../../src/services/commentary.js';

const META: MatchMeta = {
  id: 'demo',
  title: 'Test Match',
  teamA: 'Mumbai Mavericks',
  teamB: 'Bengaluru Titans',
  teamAShort: 'MUM',
  teamBShort: 'BLR',
  teamAPlayers: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11'],
  teamBPlayers: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11'],
  oversLimit: 20,
  status: 'live',
  currentCycle: 1,
  currentInnings: 1,
  lastSeq: 0,
  target: null,
  winner: null,
};

function makeBall(overrides: Partial<BallRecord> & { seq: number }): BallRecord {
  return {
    matchId: 'demo',
    matchCycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legalBall: true,
    runs: 0,
    batRuns: 0,
    extraRuns: 0,
    extraType: null,
    wicket: false,
    wicketType: null,
    batsman: 'A1',
    nonStriker: 'A2',
    bowler: 'B6',
    battingTeam: 'Mumbai Mavericks',
    bowlingTeam: 'Bengaluru Titans',
    commentary: 'Dot ball.',
    totalRuns: 0,
    totalWickets: 0,
    oversCompleted: '0.1',
    runRate: 0,
    target: null,
    requiredRunRate: null,
    inningsEnded: false,
    matchEnded: false,
    winner: null,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

describe('scorecard unit tests', () => {
  it('formats overs correctly using legal balls only', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(75)).toBe('12.3');
    expect(formatOvers(120)).toBe('20.0');
  });

  it('calculates run rate and required run rate accurately', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(12, 6)).toBe(12);
    expect(calculateRunRate(36, 18)).toBe(12);
    expect(calculateRunRate(45, 30)).toBe(9);
    expect(calculateRunRate(10, 12)).toBe(5);

    expect(calculateRequiredRunRate(101, 50, 60, 20)).toBe(5.1);
    expect(calculateRequiredRunRate(100, 100, 60, 20)).toBe(0);
    expect(calculateRequiredRunRate(150, 140, 120, 20)).toBeNull();
  });

  it('does not count wides or no-balls as legal balls and does not advance the over', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1, legalBall: false, runs: 1, batRuns: 0, extraRuns: 1, extraType: 'wide', ballInOver: 0 }),
      makeBall({ seq: 2, legalBall: false, runs: 5, batRuns: 4, extraRuns: 1, extraType: 'no-ball', ballInOver: 0 }),
      makeBall({ seq: 3, legalBall: true, runs: 1, batRuns: 1, ballInOver: 1 }),
    ];

    const state = computeInningsState(balls, META.teamA, META.teamB, META.teamAPlayers, META.teamBPlayers, 20, null);
    expect(state.totalRuns).toBe(7);
    expect(state.legalBalls).toBe(1);
    expect(state.oversCompleted).toBe('0.1');
    expect(state.extras.wides).toBe(1);
    expect(state.extras.noBalls).toBe(1);
    expect(state.extras.total).toBe(2);
    expect(state.batsmen.find((b) => b.name === 'A1')?.runs).toBe(5); // 4 off no-ball + 1 off legal ball
    expect(state.batsmen.find((b) => b.name === 'A1')?.balls).toBe(1); // only legal ball counted
    expect(state.bowlers[0].runsConceded).toBe(7);
    expect(state.bowlers[0].legalBalls).toBe(1);
    expect(state.bowlers[0].wides).toBe(1);
    expect(state.bowlers[0].noBalls).toBe(1);
  });

  it('completes an over after 6 legal balls and rotates bowler and strike properly', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1, over: 1, ballInOver: 1, batsman: 'A1', nonStriker: 'A2', runs: 0, batRuns: 0 }),
      makeBall({ seq: 2, over: 1, ballInOver: 2, batsman: 'A1', nonStriker: 'A2', runs: 1, batRuns: 1 }), // swap -> A2
      makeBall({ seq: 3, over: 1, ballInOver: 3, batsman: 'A2', nonStriker: 'A1', runs: 0, batRuns: 0 }),
      makeBall({ seq: 4, over: 1, ballInOver: 4, batsman: 'A2', nonStriker: 'A1', runs: 2, batRuns: 2 }),
      makeBall({ seq: 5, over: 1, ballInOver: 5, batsman: 'A2', nonStriker: 'A1', runs: 4, batRuns: 4 }),
      makeBall({ seq: 6, over: 1, ballInOver: 6, batsman: 'A2', nonStriker: 'A1', runs: 0, batRuns: 0 }), // over end swap -> A1
    ];

    const state = computeInningsState(balls, META.teamA, META.teamB, META.teamAPlayers, META.teamBPlayers, 20, null);
    expect(state.legalBalls).toBe(6);
    expect(state.oversCompleted).toBe('1.0');
    expect(state.currentOver).toBe(2);
    expect(state.ballsInCurrentOver).toBe(0);
    expect(state.totalRuns).toBe(7);
    expect(state.striker).toBe('A1');
    expect(state.nonStriker).toBe('A2');
    expect(state.bowler).not.toBe('B6');
  });

  it('detects innings end at 10 wickets, 20 overs, and chase win', () => {
    expect(isInningsComplete({ totalWickets: 10, legalBalls: 50, oversLimit: 20, target: null, totalRuns: 120 })).toEqual({
      ended: true,
      reason: 'all_out',
    });
    expect(isInningsComplete({ totalWickets: 4, legalBalls: 120, oversLimit: 20, target: null, totalRuns: 165 })).toEqual({
      ended: true,
      reason: 'overs_completed',
    });
    expect(isInningsComplete({ totalWickets: 3, legalBalls: 95, oversLimit: 20, target: 150, totalRuns: 150 })).toEqual({
      ended: true,
      reason: 'chase_won',
    });
    expect(isInningsComplete({ totalWickets: 9, legalBalls: 119, oversLimit: 20, target: 150, totalRuns: 149 })).toEqual({
      ended: false,
      reason: null,
    });
  });

  it('detects chase win and computes winner & target in scoreboard view', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1, innings: 1, runs: 6, batRuns: 6, over: 1, ballInOver: 1, inningsEnded: true, totalRuns: 6, totalWickets: 10 }),
      makeBall({
        seq: 2,
        innings: 2,
        battingTeam: META.teamB,
        bowlingTeam: META.teamA,
        batsman: 'B1',
        nonStriker: 'B2',
        bowler: 'A6',
        runs: 4,
        batRuns: 4,
        over: 1,
        ballInOver: 1,
        totalRuns: 4,
        target: 7,
      }),
      makeBall({
        seq: 3,
        innings: 2,
        battingTeam: META.teamB,
        bowlingTeam: META.teamA,
        batsman: 'B1',
        nonStriker: 'B2',
        bowler: 'A6',
        runs: 4,
        batRuns: 4,
        over: 1,
        ballInOver: 2,
        totalRuns: 8,
        target: 7,
        inningsEnded: true,
        matchEnded: true,
        winner: META.teamB,
      }),
    ];

    const sb = deriveScoreboard({ ...META, currentInnings: 2 }, balls);
    expect(sb.target).toBe(7);
    expect(sb.totalRuns).toBe(8);
    expect(sb.matchEnded).toBe(true);
    expect(sb.winner).toBe(META.teamB);
    expect(sb.requiredRunRate).toBe(0);
    expect(sb.runsNeeded).toBe(0);
  });

  it('guarantees scoreboard totalWickets always equals dismissed batters even on duplicate race rows', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1, batsman: 'A1', nonStriker: 'A2', wicket: true, wicketType: 'lbw', totalRuns: 0, totalWickets: 1 }),
      // Simulated legacy race duplicate where A1 was recorded out again
      makeBall({ seq: 2, batsman: 'A1', nonStriker: 'A2', wicket: true, wicketType: 'caught', totalRuns: 0, totalWickets: 1 }),
      makeBall({ seq: 3, batsman: 'A2', nonStriker: 'A3', wicket: true, wicketType: 'bowled', totalRuns: 0, totalWickets: 2 }),
      makeBall({ seq: 4, batsman: 'A4', nonStriker: 'A3', runs: 4, batRuns: 4, totalRuns: 4, totalWickets: 2 }),
    ];

    const sb = deriveScoreboard(META, balls);
    const dismissedCount = sb.batsmen.filter((b) => b.isOut).length;
    expect(sb.totalWickets).toBe(dismissedCount);
    expect(sb.totalWickets).toBe(2);
    expect(sb.totalRuns).toBe(4);
  });

  it('generates template commentary without AI key for every outcome', () => {
    const c = buildTemplateCommentary({
      batsman: 'V. Kohli',
      bowler: 'J. Bumrah',
      runs: 6,
      batRuns: 6,
      extraType: null,
      wicket: false,
      wicketType: null,
      totalRuns: 45,
      totalWickets: 1,
      oversCompleted: '5.2',
      inningsEnded: false,
      matchEnded: false,
      winner: null,
    });
    expect(c).toContain('SIX');
    expect(c).toContain('V. Kohli');
    expect(c).toContain('J. Bumrah');
  });
});
