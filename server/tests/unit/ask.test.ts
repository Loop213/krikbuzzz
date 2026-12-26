import { describe, it, expect } from 'vitest';
import {
  buildDeterministicAnswer,
  computeMatchFacts,
  REFUSAL_MESSAGE,
} from '../../src/services/ask.js';
import type { BallRecord, MatchMeta } from '../../src/services/scorecard.js';

const META: MatchMeta = {
  id: 'demo',
  title: 'Test Match',
  teamA: 'Mumbai Mavericks',
  teamB: 'Bengaluru Titans',
  teamAShort: 'MUM',
  teamBShort: 'BLR',
  teamAPlayers: ['R. Sharma', 'I. Kishan', 'S. Yadav', 'T. Varma', 'H. Pandya', 'T. David', 'R. Jadeja', 'J. Bumrah', 'G. Coetzee', 'P. Chawla', 'M. Siraj'],
  teamBPlayers: ['V. Kohli', 'F. du Plessis', 'R. Patidar', 'G. Maxwell', 'C. Green', 'D. Karthik', 'W. Hasaranga', 'M. Shami', 'J. Hazlewood', 'Y. Dayal', 'K. Sharma'],
  oversLimit: 20,
  status: 'live',
  currentCycle: 1,
  currentInnings: 1,
  lastSeq: 3,
  target: null,
  winner: null,
};

const BALLS: BallRecord[] = [
  {
    matchId: 'demo',
    seq: 1,
    matchCycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legalBall: true,
    runs: 6,
    batRuns: 6,
    extraRuns: 0,
    extraType: null,
    wicket: false,
    wicketType: null,
    batsman: 'R. Sharma',
    nonStriker: 'I. Kishan',
    bowler: 'M. Shami',
    battingTeam: 'Mumbai Mavericks',
    bowlingTeam: 'Bengaluru Titans',
    commentary: 'SIX!',
    totalRuns: 6,
    totalWickets: 0,
    oversCompleted: '0.1',
    runRate: 36,
    target: null,
    requiredRunRate: null,
    inningsEnded: false,
    matchEnded: false,
    winner: null,
    timestamp: new Date().toISOString(),
  },
  {
    matchId: 'demo',
    seq: 2,
    matchCycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 2,
    legalBall: true,
    runs: 4,
    batRuns: 4,
    extraRuns: 0,
    extraType: null,
    wicket: false,
    wicketType: null,
    batsman: 'R. Sharma',
    nonStriker: 'I. Kishan',
    bowler: 'M. Shami',
    battingTeam: 'Mumbai Mavericks',
    bowlingTeam: 'Bengaluru Titans',
    commentary: 'FOUR!',
    totalRuns: 10,
    totalWickets: 0,
    oversCompleted: '0.2',
    runRate: 30,
    target: null,
    requiredRunRate: null,
    inningsEnded: false,
    matchEnded: false,
    winner: null,
    timestamp: new Date().toISOString(),
  },
  {
    matchId: 'demo',
    seq: 3,
    matchCycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 3,
    legalBall: true,
    runs: 0,
    batRuns: 0,
    extraRuns: 0,
    extraType: null,
    wicket: true,
    wicketType: 'caught',
    batsman: 'R. Sharma',
    nonStriker: 'I. Kishan',
    bowler: 'M. Shami',
    battingTeam: 'Mumbai Mavericks',
    bowlingTeam: 'Bengaluru Titans',
    commentary: 'WICKET!',
    totalRuns: 10,
    totalWickets: 1,
    oversCompleted: '0.3',
    runRate: 20,
    target: null,
    requiredRunRate: null,
    inningsEnded: false,
    matchEnded: false,
    winner: null,
    timestamp: new Date().toISOString(),
  },
];

describe('ask-the-match grounding & guardrails unit tests', () => {
  it('computes accurate top scorer, most sixes, and last wicket from balls', () => {
    const facts = computeMatchFacts(META, BALLS);
    expect(facts.topScorer?.name).toBe('R. Sharma');
    expect(facts.topScorer?.runs).toBe(10);
    expect(facts.mostSixes?.name).toBe('R. Sharma');
    expect(facts.mostSixes?.sixes).toBe(1);
    expect(facts.lastWicket?.batsman).toBe('R. Sharma');
    expect(facts.lastWicket?.bowler).toBe('M. Shami');
  });

  it('answers top scorer using exact DB-computed numbers', () => {
    const facts = computeMatchFacts(META, BALLS);
    const res = buildDeterministicAnswer('Who is the top scorer?', facts);
    expect(res.refused).toBe(false);
    expect(res.answer).toContain('R. Sharma');
    expect(res.answer).toContain('10');
    expect(res.answer).toContain('3');
  });

  it('refuses unanswerable and external questions cleanly', () => {
    const facts = computeMatchFacts(META, BALLS);
    expect(buildDeterministicAnswer('What is Virat Kohli age?', facts).refused).toBe(true);
    expect(buildDeterministicAnswer('Who will win this match?', facts).refused).toBe(true);
    expect(buildDeterministicAnswer('What is the weather forecast today?', facts).refused).toBe(true);
    expect(buildDeterministicAnswer('Who won the 2011 World Cup?', facts).refused).toBe(true);
    expect(buildDeterministicAnswer('What is the capital of France?', facts).answer).toBe(REFUSAL_MESSAGE);
  });

  it('uses grammatically correct singular/plural forms (never "1 fours", "1 sixes", "1 wickets")', () => {
    const facts = computeMatchFacts(META, BALLS);
    const topRes = buildDeterministicAnswer('Who is the top scorer?', facts);
    expect(topRes.answer).toContain('1 four');
    expect(topRes.answer).not.toContain('1 fours');
    expect(topRes.answer).toContain('1 six');
    expect(topRes.answer).not.toContain('1 sixes');

    const overRes = buildDeterministicAnswer('What happened in over 1?', facts);
    expect(overRes.answer).toContain('1 wicket');
    expect(overRes.answer).not.toContain('1 wickets');
    expect(overRes.answer).toContain('1 four');
    expect(overRes.answer).not.toContain('1 fours');
    expect(overRes.answer).toContain('1 six');
    expect(overRes.answer).not.toContain('1 sixes');

    const foursRes = buildDeterministicAnswer('Most fours?', facts);
    expect(foursRes.answer).toContain('1 four');
    expect(foursRes.answer).not.toContain('1 fours');

    const wcRes = buildDeterministicAnswer('Who will win the next World Cup?', facts);
    expect(wcRes.refused).toBe(true);
  });

  it('refuses when no balls exist yet', () => {
    const facts = computeMatchFacts(META, []);
    const res = buildDeterministicAnswer('Who is the top scorer?', facts);
    expect(res.refused).toBe(true);
  });
});
