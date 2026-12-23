import { deriveScoreboard, type BallRecord, type MatchMeta, type ScoreboardView } from './scorecard.js';
import { callGroundedLlm } from './ai.js';

export interface MatchFacts {
  hasData: boolean;
  scoreboard: ScoreboardView;
  topScorer: { name: string; runs: number; balls: number; fours: number; sixes: number } | null;
  topWicketTaker: { name: string; wickets: number; runsConceded: number; overs: string } | null;
  mostSixes: { name: string; sixes: number } | null;
  mostFours: { name: string; fours: number } | null;
  lastWicket: { batsman: string; bowler: string; wicketType: string | null; over: string } | null;
  totalFours: number;
  totalSixes: number;
  totalBallsRecorded: number;
  allTimeTopScorer: { name: string; runs: number; balls: number } | null;
  allTimeTopWicketTaker: { name: string; wickets: number; runsConceded: number } | null;
}

export const REFUSAL_MESSAGE =
  "I don't have that data for this match yet. I can only answer questions using this match's stored ball-by-ball data and scorecard.";

const UNANSWERABLE_PATTERNS: RegExp[] = [
  /\b(age|old is|birthday|born|height|weight|wife|married|girlfriend|family|salary|net worth|contract|auction|price)\b/i,
  /\b(weather|rain forecast|pitch report|stadium capacity|umpire|referee|coach|owner|sponsor|tv channel|ticket)\b/i,
  /\b(world cup|ipl history|career|test match|odi|ranking|icc|previous season|last year|next match|other match)\b/i,
  /\b(who will win|predict|guarantee|probability of winning|final score will be|betting|odds|fantasy)\b/i,
  /\b(president|prime minister|capital of|recipe|code|javascript|python|math|homework)\b/i,
];

export function computeMatchFacts(meta: MatchMeta, cycleBalls: BallRecord[]): MatchFacts {
  const scoreboard = deriveScoreboard(meta, cycleBalls);
  const ordered = [...cycleBalls].sort((a, b) => a.seq - b.seq);

  const batTotals = new Map<string, { name: string; runs: number; balls: number; fours: number; sixes: number }>();
  const bowlTotals = new Map<string, { name: string; wickets: number; runsConceded: number; legalBalls: number }>();
  let totalFours = 0;
  let totalSixes = 0;
  let lastWicket: MatchFacts['lastWicket'] = null;

  for (const b of ordered) {
    const bat = batTotals.get(b.batsman) || { name: b.batsman, runs: 0, balls: 0, fours: 0, sixes: 0 };
    bat.runs += b.batRuns;
    if (b.legalBall) bat.balls += 1;
    if (b.batRuns === 4) {
      bat.fours += 1;
      totalFours += 1;
    }
    if (b.batRuns === 6) {
      bat.sixes += 1;
      totalSixes += 1;
    }
    batTotals.set(b.batsman, bat);

    const bowl = bowlTotals.get(b.bowler) || { name: b.bowler, wickets: 0, runsConceded: 0, legalBalls: 0 };
    bowl.runsConceded += b.runs;
    if (b.legalBall) bowl.legalBalls += 1;
    if (b.wicket) {
      bowl.wickets += 1;
      lastWicket = {
        batsman: b.batsman,
        bowler: b.bowler,
        wicketType: b.wicketType,
        over: b.oversCompleted,
      };
    }
    bowlTotals.set(b.bowler, bowl);
  }

  // Active innings top scorer & wicket taker (prefer current innings, also track match-wide)
  const currentTopScorer = [...scoreboard.batsmen].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const currentTopBowler =
    [...scoreboard.bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] || null;

  const allTimeTopScorer =
    Array.from(batTotals.values()).sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const allTimeTopWicketTaker =
    Array.from(bowlTotals.values()).sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] || null;

  const mostSixesEntry = Array.from(batTotals.values())
    .filter((b) => b.sixes > 0)
    .sort((a, b) => b.sixes - a.sixes || b.runs - a.runs)[0];

  const mostFoursEntry = Array.from(batTotals.values())
    .filter((b) => b.fours > 0)
    .sort((a, b) => b.fours - a.fours || b.runs - a.runs)[0];

  return {
    hasData: ordered.length > 0,
    scoreboard,
    topScorer: currentTopScorer
      ? {
          name: currentTopScorer.name,
          runs: currentTopScorer.runs,
          balls: currentTopScorer.balls,
          fours: currentTopScorer.fours,
          sixes: currentTopScorer.sixes,
        }
      : null,
    topWicketTaker: currentTopBowler
      ? {
          name: currentTopBowler.name,
          wickets: currentTopBowler.wickets,
          runsConceded: currentTopBowler.runsConceded,
          overs: currentTopBowler.overs,
        }
      : null,
    mostSixes: mostSixesEntry ? { name: mostSixesEntry.name, sixes: mostSixesEntry.sixes } : null,
    mostFours: mostFoursEntry ? { name: mostFoursEntry.name, fours: mostFoursEntry.fours } : null,
    lastWicket,
    totalFours,
    totalSixes,
    totalBallsRecorded: ordered.length,
    allTimeTopScorer: allTimeTopScorer
      ? { name: allTimeTopScorer.name, runs: allTimeTopScorer.runs, balls: allTimeTopScorer.balls }
      : null,
    allTimeTopWicketTaker: allTimeTopWicketTaker
      ? {
          name: allTimeTopWicketTaker.name,
          wickets: allTimeTopWicketTaker.wickets,
          runsConceded: allTimeTopWicketTaker.runsConceded,
        }
      : null,
  };
}

export function buildDeterministicAnswer(
  question: string,
  facts: MatchFacts
): { answer: string; grounded: boolean; refused: boolean; intent: string } {
  const q = question.toLowerCase().trim();

  if (UNANSWERABLE_PATTERNS.some((re) => re.test(q))) {
    return { answer: REFUSAL_MESSAGE, grounded: true, refused: true, intent: 'out_of_scope' };
  }

  if (!facts.hasData) {
    return {
      answer: "I don't have that data for this match yet — no balls have been bowled in the current cycle.",
      grounded: true,
      refused: true,
      intent: 'no_data',
    };
  }

  const sb = facts.scoreboard;

  if (/\b(top scorer|highest scorer|most runs|leading scorer|best batter|best batsman|who scored the most)\b/i.test(q)) {
    const top = facts.topScorer;
    if (!top) return { answer: REFUSAL_MESSAGE, grounded: true, refused: true, intent: 'top_scorer' };
    return {
      answer: `The top scorer in the current innings (${sb.battingTeam}) is ${top.name} with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`,
      grounded: true,
      refused: false,
      intent: 'top_scorer',
    };
  }

  if (/\b(most wickets|top bowler|best bowler|leading wicket|who took the most wickets)\b/i.test(q)) {
    const bw = facts.topWicketTaker;
    if (!bw) return { answer: REFUSAL_MESSAGE, grounded: true, refused: true, intent: 'top_bowler' };
    return {
      answer: `The leading bowler in the current innings is ${bw.name} with ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} for ${bw.runsConceded} runs in ${bw.overs} overs.`,
      grounded: true,
      refused: false,
      intent: 'top_bowler',
    };
  }

  if (/\b(most six|most 6s|biggest hitter|maximum sixes)\b/i.test(q)) {
    if (!facts.mostSixes) {
      return {
        answer: 'No sixes have been hit in the current match cycle yet.',
        grounded: true,
        refused: false,
        intent: 'most_sixes',
      };
    }
    return {
      answer: `${facts.mostSixes.name} has hit the most sixes with ${facts.mostSixes.sixes}. Overall, ${facts.totalSixes} sixes have been hit so far.`,
      grounded: true,
      refused: false,
      intent: 'most_sixes',
    };
  }

  if (/\b(most four|most 4s|boundaries)\b/i.test(q)) {
    if (!facts.mostFours) {
      return {
        answer: `So far there have been ${facts.totalFours} fours and ${facts.totalSixes} sixes in this match cycle.`,
        grounded: true,
        refused: false,
        intent: 'most_fours',
      };
    }
    return {
      answer: `${facts.mostFours.name} has hit the most fours with ${facts.mostFours.fours}. Overall: ${facts.totalFours} fours and ${facts.totalSixes} sixes.`,
      grounded: true,
      refused: false,
      intent: 'most_fours',
    };
  }

  if (/\b(last wicket|recent wicket|who got out|latest dismissal)\b/i.test(q)) {
    if (!facts.lastWicket) {
      return {
        answer: 'No wickets have fallen in the current match cycle yet.',
        grounded: true,
        refused: false,
        intent: 'last_wicket',
      };
    }
    return {
      answer: `The last wicket was ${facts.lastWicket.batsman}, ${facts.lastWicket.wicketType || 'out'} bowled by ${facts.lastWicket.bowler} at ${facts.lastWicket.over} overs.`,
      grounded: true,
      refused: false,
      intent: 'last_wicket',
    };
  }

  if (/\b(partnership|current stand)\b/i.test(q)) {
    return {
      answer: `The current partnership is ${sb.partnership.runs} runs off ${sb.partnership.balls} legal balls between ${sb.striker?.name || 'N/A'} and ${sb.nonStriker?.name || 'N/A'}.`,
      grounded: true,
      refused: false,
      intent: 'partnership',
    };
  }

  if (/\b(run rate|crr|rrr|required rate|required run rate)\b/i.test(q)) {
    const reqPart =
      sb.requiredRunRate !== null && sb.target !== null
        ? ` Target is ${sb.target}, required run rate is ${sb.requiredRunRate.toFixed(2)}.`
        : '';
    return {
      answer: `${sb.battingTeam}'s current run rate is ${sb.runRate.toFixed(2)} at ${sb.totalRuns}/${sb.totalWickets} (${sb.oversCompleted} overs).${reqPart}`,
      grounded: true,
      refused: false,
      intent: 'run_rate',
    };
  }

  if (/\b(target|need to win|chase|runs needed)\b/i.test(q)) {
    if (sb.target === null) {
      return {
        answer: `This is the 1st innings, so there is no target yet. ${sb.battingTeam} are ${sb.totalRuns}/${sb.totalWickets} in ${sb.oversCompleted} overs.`,
        grounded: true,
        refused: false,
        intent: 'target',
      };
    }
    return {
      answer: `Target is ${sb.target}. ${sb.battingTeam} are ${sb.totalRuns}/${sb.totalWickets} (${sb.oversCompleted} ov) and need ${sb.runsNeeded ?? 0} runs in ${sb.ballsRemaining ?? 0} balls (RRR ${sb.requiredRunRate?.toFixed(2) ?? '0.00'}).`,
      grounded: true,
      refused: false,
      intent: 'target',
    };
  }

  if (/\b(batting|crease|batsman|batsmen|batter|on strike|who is batting|bowler|bowling)\b/i.test(q)) {
    const strikerStr = sb.striker ? `${sb.striker.name} (${sb.striker.runs} off ${sb.striker.balls})` : 'N/A';
    const nonStrikerStr = sb.nonStriker
      ? `${sb.nonStriker.name} (${sb.nonStriker.runs} off ${sb.nonStriker.balls})`
      : 'N/A';
    const bowlerStr = sb.currentBowler
      ? `${sb.currentBowler.name} (${sb.currentBowler.wickets}/${sb.currentBowler.runsConceded} in ${sb.currentBowler.overs} ov)`
      : 'N/A';
    return {
      answer: `At the crease: ${strikerStr}* and ${nonStrikerStr}. Current bowler: ${bowlerStr}.`,
      grounded: true,
      refused: false,
      intent: 'crease',
    };
  }

  if (/\b(extra|extras|wide|wides|no-ball|no ball)\b/i.test(q)) {
    return {
      answer: `Extras in the current innings total ${sb.extras.total} (${sb.extras.wides} wides, ${sb.extras.noBalls} no-balls).`,
      grounded: true,
      refused: false,
      intent: 'extras',
    };
  }

  if (/\b(score|scorecard|match status|what is happening|update|summary|overs?|wickets?)\b/i.test(q)) {
    const reqPart = sb.target !== null ? ` Target: ${sb.target}, RRR: ${sb.requiredRunRate?.toFixed(2) ?? 'N/A'}.` : '';
    const topPart = facts.topScorer ? ` Top scorer: ${facts.topScorer.name} (${facts.topScorer.runs} off ${facts.topScorer.balls}).` : '';
    return {
      answer: `${sb.battingTeam} are ${sb.totalRuns}/${sb.totalWickets} after ${sb.oversCompleted} overs (CRR ${sb.runRate.toFixed(2)}).${reqPart}${topPart}`,
      grounded: true,
      refused: false,
      intent: 'score',
    };
  }

  // Anything not clearly answerable from our computed match facts is safely refused!
  return { answer: REFUSAL_MESSAGE, grounded: true, refused: true, intent: 'unknown_refusal' };
}

export async function answerMatchQuestion(
  question: string,
  meta: MatchMeta,
  cycleBalls: BallRecord[]
): Promise<{ answer: string; refused: boolean; factsUsed: string }> {
  const facts = computeMatchFacts(meta, cycleBalls);
  const deterministic = buildDeterministicAnswer(question, facts);

  // Never send refused/out-of-scope questions to LLM — guarantee deterministic refusal!
  if (deterministic.refused) {
    return { answer: deterministic.answer, refused: true, factsUsed: deterministic.intent };
  }

  // Optional LLM phrasing strictly grounded ONLY in our deterministic computed answer & facts.
  // If no API key, timeout, or LLM attempts to alter/hallucinate numbers, fall back to deterministic answer.
  const phrased = await callGroundedLlm({
    systemPrompt:
      'You are Krikbuzz Live assistant. Rephrase the provided verified match fact into ONE concise, natural sentence. STRICT RULES: (1) Use ONLY the exact numbers, players, and facts provided below. (2) NEVER add, guess, or invent any stat. (3) If data is missing, say you do not have that data.',
    userPrompt: `User question: ${JSON.stringify(question)}\nVerified fact: ${deterministic.answer}`,
    maxTokens: 80,
    timeoutMs: 3000,
  });

  if (!phrased) {
    return { answer: deterministic.answer, refused: false, factsUsed: deterministic.intent };
  }

  // Safety check: ensure all integer numbers appearing in deterministic answer survive in LLM output
  const requiredNumbers = deterministic.answer.match(/\d+(\.\d+)?/g) || [];
  const preservesAllNumbers = requiredNumbers.every((n) => phrased.includes(n));
  if (!preservesAllNumbers) {
    return { answer: deterministic.answer, refused: false, factsUsed: deterministic.intent };
  }

  return { answer: phrased, refused: false, factsUsed: deterministic.intent };
}
