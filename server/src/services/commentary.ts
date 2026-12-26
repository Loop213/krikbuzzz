import type { BallRecord } from './scorecard.js';

export function buildTemplateCommentary(ball: {
  batsman: string;
  bowler: string;
  runs: number;
  batRuns: number;
  extraType: string | null;
  wicket: boolean;
  wicketType: string | null;
  totalRuns: number;
  totalWickets: number;
  oversCompleted: string;
  inningsEnded: boolean;
  matchEnded: boolean;
  winner: string | null;
}): string {
  const { batsman, bowler, runs, batRuns, extraType, wicket, wicketType, oversCompleted } = ball;

  let base: string;
  if (wicket) {
    const how = wicketType || 'out';
    base = `WICKET! ${bowler} strikes — ${batsman} is ${how}! Score now ${ball.totalRuns}/${ball.totalWickets} (${oversCompleted} ov).`;
  } else if (extraType === 'wide') {
    base = `Wide ball from ${bowler}, straying down the leg side. ${runs} extra${runs > 1 ? 's' : ''} added.`;
  } else if (extraType === 'no-ball') {
    base =
      batRuns > 0
        ? `No-ball by ${bowler}! ${batsman} cashes in for ${batRuns} run${batRuns > 1 ? 's' : ''} (${runs} total).`
        : `No-ball called against ${bowler} — overstepped! 1 extra run.`;
  } else if (batRuns === 6) {
    base = `SIX! ${batsman} launches ${bowler} high over the ropes! Massive hit!`;
  } else if (batRuns === 4) {
    base = `FOUR! Crisp shot by ${batsman} off ${bowler} racing away to the boundary.`;
  } else if (batRuns === 0) {
    base = `Dot ball. Tight delivery from ${bowler}, ${batsman} defends safely.`;
  } else if (batRuns === 3) {
    base = `Three runs! ${batsman} places ${bowler} into the gap and sprints hard.`;
  } else if (batRuns === 2) {
    base = `Two runs. Good running by ${batsman} off ${bowler}.`;
  } else {
    base = `1 run. ${batsman} nudges ${bowler} into the outfield and rotates strike.`;
  }

  if (ball.matchEnded && ball.winner) {
    return `${base} ${ball.winner === 'Tie' ? 'Match ends in a thrilling tie!' : `${ball.winner} win the match!`}`;
  }
  if (ball.inningsEnded) {
    return `${base} End of the innings at ${ball.totalRuns}/${ball.totalWickets} (${oversCompleted} ov).`;
  }
  return base;
}

export function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

export function buildInningsHighlights(
  inningsBalls: BallRecord[],
  battingTeam: string,
  totalRuns: number,
  totalWickets: number,
  oversCompleted: string
): string[] {
  const ordered = [...inningsBalls].sort((a, b) => a.seq - b.seq);
  if (ordered.length === 0) {
    return [`${battingTeam} finished at ${totalRuns}/${totalWickets} (${oversCompleted} overs).`];
  }

  const batMap = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
  const bowlMap = new Map<string, { wickets: number; runs: number }>();
  let totalFours = 0;
  let totalSixes = 0;

  for (const b of ordered) {
    const bat = batMap.get(b.batsman) || { runs: 0, balls: 0, fours: 0, sixes: 0 };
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
    batMap.set(b.batsman, bat);

    const bowl = bowlMap.get(b.bowler) || { wickets: 0, runs: 0 };
    bowl.runs += b.runs;
    if (b.wicket) bowl.wickets += 1;
    bowlMap.set(b.bowler, bowl);
  }

  const topBatter = Array.from(batMap.entries()).sort((a, b) => b[1].runs - a[1].runs)[0];
  const topBowler = Array.from(bowlMap.entries()).sort(
    (a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs
  )[0];

  const highlights: string[] = [
    `${battingTeam} posted ${totalRuns}/${totalWickets} in ${oversCompleted} overs (${plural(totalFours, 'four')}, ${plural(totalSixes, 'six', 'sixes')}).`,
  ];

  if (topBatter) {
    highlights.push(
      `Top scorer: ${topBatter[0]} with ${plural(topBatter[1].runs, 'run')} off ${plural(topBatter[1].balls, 'ball')}.`
    );
  }

  if (topBowler) {
    highlights.push(
      `Pick of the bowlers: ${topBowler[0]} with ${topBowler[1].wickets}/${topBowler[1].runs}.`
    );
  }

  return highlights.slice(0, 3);
}
