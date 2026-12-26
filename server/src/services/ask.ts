import { deriveScoreboard, type BallRecord, type MatchMeta, type ScoreboardView } from './scorecard.js';
import { callGroundedLlm } from './ai.js';
import { plural } from './commentary.js';

export type AskLanguage = 'english' | 'hinglish' | 'hindi';

export interface AnswerCard {
  title: string;
  bigStat: string;
  subtitle: string;
  bars?: Array<{ label: string; value: number; max: number; suffix?: string }>;
}

export interface MatchFacts {
  hasData: boolean;
  scoreboard: ScoreboardView;
  topScorer: { name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number } | null;
  topScorers: Array<{ name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number }>;
  topBowlers: Array<{ name: string; wickets: number; runsConceded: number; overs: string; economy: number; legalBalls: number }>;
  mostSixes: { name: string; sixes: number } | null;
  mostFours: { name: string; fours: number } | null;
  lastWicket: { batsman: string; bowler: string; wicketType: string | null; over: string } | null;
  totalFours: number;
  totalSixes: number;
  totalBallsRecorded: number;
  last5OversRuns: number;
  last10Balls: BallRecord[];
  ballsSinceLastBoundary: number | null;
  ballsSinceLastWicket: number | null;
  overStats: Record<number, { runs: number; wickets: number; fours: number; sixes: number; balls: number }>;
  biggestOver: { over: number; runs: number; wickets: number } | null;
  projectedScore: number | null;
  wicketsInHand: number;
  cycleBalls: BallRecord[];
  matchups: Map<string, { batter: string; bowler: string; runs: number; balls: number; dismissals: number }>;
  lastSeq: number;
}

export const REFUSAL_MESSAGE =
  "I don't have that data for this match yet. I can only answer questions using this match's stored ball-by-ball data and scorecard.";

const UNANSWERABLE_PATTERNS: RegExp[] = [
  /\b(age|old is|birthday|born|height|weight|wife|married|girlfriend|family|salary|net worth|contract|auction|price)\b/i,
  /\b(weather|rain forecast|pitch report|stadium capacity|umpire|referee|coach|owner|sponsor|tv channel|ticket)\b/i,
  /\b(world cup|career|ranking|icc|previous season|last year|next match|other match)\b/i,
  /\b(who will win|guarantee|probability of winning|betting|odds|fantasy)\b/i,
  /\b(president|prime minister|capital of|recipe|code|javascript|python|homework)\b/i,
];

function wrapLang(en: string, hi: string, dv: string, lang: AskLanguage): string {
  if (lang === 'hinglish') return hi;
  if (lang === 'hindi') return dv;
  return en;
}

export function computeMatchFacts(meta: MatchMeta, cycleBalls: BallRecord[]): MatchFacts {
  const scoreboard = deriveScoreboard(meta, cycleBalls);
  const ordered = [...cycleBalls].sort((a, b) => a.seq - b.seq);
  const activeInnBalls = ordered.filter((b) => b.innings === scoreboard.innings);

  const batTotals = new Map<string, { name: string; runs: number; balls: number; fours: number; sixes: number }>();
  const bowlTotals = new Map<string, { name: string; wickets: number; runsConceded: number; legalBalls: number }>();
  const overStats: Record<number, { runs: number; wickets: number; fours: number; sixes: number; balls: number }> = {};
  const matchups = new Map<string, { batter: string; bowler: string; runs: number; balls: number; dismissals: number }>();

  let totalFours = 0;
  let totalSixes = 0;
  let lastWicket: MatchFacts['lastWicket'] = null;
  let lastBoundaryIdx = -1;
  let lastWicketIdx = -1;

  for (let i = 0; i < activeInnBalls.length; i++) {
    const b = activeInnBalls[i];
    const bat = batTotals.get(b.batsman) || { name: b.batsman, runs: 0, balls: 0, fours: 0, sixes: 0 };
    bat.runs += b.batRuns;
    if (b.legalBall) bat.balls += 1;
    if (b.batRuns === 4) {
      bat.fours += 1;
      totalFours += 1;
      lastBoundaryIdx = i;
    }
    if (b.batRuns === 6) {
      bat.sixes += 1;
      totalSixes += 1;
      lastBoundaryIdx = i;
    }
    batTotals.set(b.batsman, bat);

    const bowl = bowlTotals.get(b.bowler) || { name: b.bowler, wickets: 0, runsConceded: 0, legalBalls: 0 };
    bowl.runsConceded += b.runs;
    if (b.legalBall) bowl.legalBalls += 1;
    if (b.wicket) {
      bowl.wickets += 1;
      lastWicketIdx = i;
      lastWicket = {
        batsman: b.batsman,
        bowler: b.bowler,
        wicketType: b.wicketType,
        over: b.oversCompleted,
      };
    }
    bowlTotals.set(b.bowler, bowl);

    const ov = overStats[b.over] || { runs: 0, wickets: 0, fours: 0, sixes: 0, balls: 0 };
    ov.runs += b.runs;
    if (b.legalBall) ov.balls += 1;
    if (b.wicket) ov.wickets += 1;
    if (b.batRuns === 4) ov.fours += 1;
    if (b.batRuns === 6) ov.sixes += 1;
    overStats[b.over] = ov;

    const mk = `${b.batsman.toLowerCase()}__${b.bowler.toLowerCase()}`;
    const mu = matchups.get(mk) || { batter: b.batsman, bowler: b.bowler, runs: 0, balls: 0, dismissals: 0 };
    mu.runs += b.batRuns;
    if (b.legalBall) mu.balls += 1;
    if (b.wicket) mu.dismissals += 1;
    matchups.set(mk, mu);
  }

  const topScorers = [...scoreboard.batsmen]
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)
    .map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
    }));

  const topBowlers = [...scoreboard.bowlers]
    .sort((a, b) => b.wickets - a.wickets || a.economy - b.economy)
    .map((bw) => ({
      name: bw.name,
      wickets: bw.wickets,
      runsConceded: bw.runsConceded,
      overs: bw.overs,
      economy: bw.economy,
      legalBalls: bw.legalBalls,
    }));

  const mostSixesEntry = Array.from(batTotals.values())
    .filter((b) => b.sixes > 0)
    .sort((a, b) => b.sixes - a.sixes || b.runs - a.runs)[0];

  const mostFoursEntry = Array.from(batTotals.values())
    .filter((b) => b.fours > 0)
    .sort((a, b) => b.fours - a.fours || b.runs - a.runs)[0];

  const maxOver = Math.max(0, ...Object.keys(overStats).map(Number));
  let last5OversRuns = 0;
  for (let ov = Math.max(1, maxOver - 4); ov <= maxOver; ov++) {
    last5OversRuns += overStats[ov]?.runs || 0;
  }

  const biggestOverEntry = Object.entries(overStats)
    .map(([ov, s]) => ({ over: Number(ov), runs: s.runs, wickets: s.wickets }))
    .sort((a, b) => b.runs - a.runs)[0] || null;

  const ballsSinceLastBoundary =
    lastBoundaryIdx >= 0
      ? activeInnBalls.slice(lastBoundaryIdx + 1).filter((b) => b.legalBall).length
      : null;
  const ballsSinceLastWicket =
    lastWicketIdx >= 0
      ? activeInnBalls.slice(lastWicketIdx + 1).filter((b) => b.legalBall).length
      : null;

  const projectedScore =
    scoreboard.legalBalls > 0 ? Math.round(scoreboard.runRate * meta.oversLimit) : null;

  const lastSeq = ordered.length > 0 ? ordered[ordered.length - 1].seq : meta.lastSeq;

  return {
    hasData: ordered.length > 0,
    scoreboard,
    topScorer: topScorers[0] || null,
    topScorers,
    topBowlers,
    mostSixes: mostSixesEntry ? { name: mostSixesEntry.name, sixes: mostSixesEntry.sixes } : null,
    mostFours: mostFoursEntry ? { name: mostFoursEntry.name, fours: mostFoursEntry.fours } : null,
    lastWicket,
    totalFours,
    totalSixes,
    totalBallsRecorded: ordered.length,
    last5OversRuns,
    last10Balls: activeInnBalls.slice(-10),
    ballsSinceLastBoundary,
    ballsSinceLastWicket,
    overStats,
    biggestOver: biggestOverEntry,
    projectedScore,
    wicketsInHand: Math.max(0, 10 - scoreboard.totalWickets),
    cycleBalls: activeInnBalls,
    matchups,
    lastSeq,
  };
}

export function getSituationSuggestions(facts: MatchFacts): string[] {
  const sb = facts.scoreboard;
  const chips: string[] = [];

  if (sb.innings === 2 && sb.target !== null && !sb.matchEnded) {
    chips.push('Runs needed?', 'Required run rate?', 'Wickets in hand?');
  }
  if (facts.ballsSinceLastWicket !== null && facts.ballsSinceLastWicket <= 6) {
    chips.push('Last wicket?', 'Balls since last wicket?');
  }
  if (!sb.matchEnded && sb.innings === 1) {
    chips.push('Projected score?', 'Last 5 overs runs?');
  }

  chips.push('Top scorer?', 'Best bowler?', 'Most sixes?', 'Biggest over?', 'Last 10 balls?');
  return Array.from(new Set(chips)).slice(0, 6);
}

export function buildDeterministicAnswer(
  question: string,
  facts: MatchFacts,
  language: AskLanguage = 'english'
): {
  answer: string;
  grounded: boolean;
  refused: boolean;
  intent: string;
  card?: AnswerCard;
  followUps?: string[];
  scope: string;
} {
  const q = question.toLowerCase().trim();
  const scope = `Live demo match · seq up to #${facts.lastSeq}`;

  if (UNANSWERABLE_PATTERNS.some((re) => re.test(q))) {
    return {
      answer: wrapLang(
        REFUSAL_MESSAGE,
        'Mere paas is match ka ye data nahi hai. Main sirf stored ball-by-ball aur scorecard data se hi jawab de sakta hoon.',
        'मेरे पास इस मैच का यह डेटा नहीं है। मैं केवल संग्रहीत बॉल-दर-बॉल और स्कोरकार्ड डेटा से ही उत्तर दे सकता हूँ।',
        language
      ),
      grounded: true,
      refused: true,
      intent: 'out_of_scope',
      scope,
    };
  }

  if (!facts.hasData) {
    return {
      answer: "I don't have that data for this match yet — no balls have been bowled in the current cycle.",
      grounded: true,
      refused: true,
      intent: 'no_data',
      scope,
    };
  }

  const sb = facts.scoreboard;

  // Comparison: "Who scored more, X or Y?"
  const compareMatch = q.match(/(?:who scored more|compare)[,:]?\s*([a-z.\s]+?)\s+(?:or|vs|and)\s+([a-z.\s?]+)/i);
  if (compareMatch) {
    const aQuery = compareMatch[1].trim().toLowerCase();
    const bQuery = compareMatch[2].replace('?', '').trim().toLowerCase();
    const a = facts.topScorers.find((p) => p.name.toLowerCase().includes(aQuery));
    const b = facts.topScorers.find((p) => p.name.toLowerCase().includes(bQuery));
    if (a && b) {
      const lead = a.runs === b.runs ? 'Both are tied' : a.runs > b.runs ? `${a.name} leads` : `${b.name} leads`;
      return {
        answer: `${lead}: ${a.name} has ${a.runs} (${a.balls}b) vs ${b.name} with ${b.runs} (${b.balls}b).`,
        grounded: true,
        refused: false,
        intent: 'compare',
        card: {
          title: 'Batter Comparison',
          bigStat: lead,
          subtitle: `${a.name} vs ${b.name}`,
          bars: [
            { label: a.name, value: a.runs, max: Math.max(1, a.runs, b.runs), suffix: ' r' },
            { label: b.name, value: b.runs, max: Math.max(1, a.runs, b.runs), suffix: ' r' },
          ],
        },
        followUps: ['Top scorer?', 'Most sixes?'],
        scope,
      };
    }
  }

  // Head-to-head: "X vs Y"
  const vsMatch = q.match(/([a-z.]+(?:\s+[a-z.]+)?)\s+vs\s+([a-z.]+(?:\s+[a-z.]+)?)/i);
  if (vsMatch) {
    const p1 = vsMatch[1].trim().toLowerCase();
    const p2 = vsMatch[2].replace('?', '').trim().toLowerCase();
    let hit = null;
    for (const m of facts.matchups.values()) {
      const bl = m.batter.toLowerCase();
      const bwl = m.bowler.toLowerCase();
      if ((bl.includes(p1) && bwl.includes(p2)) || (bl.includes(p2) && bwl.includes(p1))) {
        hit = m;
        break;
      }
    }
    if (hit) {
      return {
        answer: `In this match, ${hit.batter} vs ${hit.bowler}: ${hit.runs} runs off ${hit.balls} balls, ${hit.dismissals} dismissal${hit.dismissals === 1 ? '' : 's'}.`,
        grounded: true,
        refused: false,
        intent: 'matchup',
        card: {
          title: 'Head-to-Head',
          bigStat: `${hit.runs} (${hit.balls}b)`,
          subtitle: `${hit.batter} vs ${hit.bowler} · ${hit.dismissals} out`,
        },
        followUps: ['Best bowler?', 'Top scorer?'],
        scope,
      };
    }
  }

  // Over-by-over summary: "What happened in over 12?" / "over 5 me kya hua"
  const overMatch = q.match(/\bover\s+(\d{1,2})\b/i);
  if (overMatch) {
    const ovNum = Number(overMatch[1]);
    const st = facts.overStats[ovNum];
    if (!st) {
      return {
        answer: `Over ${ovNum} has not been bowled in this innings yet.`,
        grounded: true,
        refused: true,
        intent: 'over_summary',
        scope,
      };
    }
    return {
      answer: wrapLang(
        `In over ${ovNum}: ${plural(st.runs, 'run')}, ${plural(st.wickets, 'wicket')}, ${plural(st.fours, 'four')}, and ${plural(st.sixes, 'six', 'sixes')}.`,
        `Over ${ovNum} me ${plural(st.runs, 'run')}, ${plural(st.wickets, 'wicket')}, ${plural(st.fours, 'four')} aur ${plural(st.sixes, 'six', 'sixes')} aaye.`,
        `ओवर ${ovNum} में ${st.runs} रन, ${st.wickets} विकेट, ${st.fours} चौके और ${st.sixes} छक्के लगे।`,
        language
      ),
      grounded: true,
      refused: false,
      intent: 'over_summary',
      card: {
        title: `Over ${ovNum} Summary`,
        bigStat: plural(st.runs, 'run'),
        subtitle: `${st.wickets} W · ${plural(st.fours, 'four')} · ${plural(st.sixes, 'six', 'sixes')}`,
      },
      followUps: ['Biggest over?', 'Last 5 overs runs?'],
      scope,
    };
  }

  // Second top scorer
  if (/\b(second top scorer|2nd top scorer|second highest|2nd highest|dusra top scorer)\b/i.test(q)) {
    const second = facts.topScorers[1];
    if (!second) return { answer: 'Only one batter has batted so far.', grounded: true, refused: true, intent: 'second_scorer', scope };
    return {
      answer: `Second top scorer is ${second.name} with ${second.runs} runs off ${second.balls} balls (SR ${second.strikeRate.toFixed(1)}).`,
      grounded: true,
      refused: false,
      intent: 'second_scorer',
      card: {
        title: '2nd Top Scorer',
        bigStat: `${second.runs} (${second.balls})`,
        subtitle: `${second.name} · SR ${second.strikeRate.toFixed(1)}`,
      },
      followUps: ['Top scorer?', 'Most sixes?'],
      scope,
    };
  }

  // Top scorer (English + Hinglish)
  if (/\b(top scorer|highest scorer|most runs|leading scorer|best batter|best batsman|sabse zyada run|jyada run|who scored the most)\b/i.test(q)) {
    const top = facts.topScorers[0];
    if (!top) return { answer: REFUSAL_MESSAGE, grounded: true, refused: true, intent: 'top_scorer', scope };
    const top3 = facts.topScorers.slice(0, 3);
    const maxR = Math.max(1, top3[0]?.runs || 1);
    return {
      answer: wrapLang(
        `The top scorer in the current innings (${sb.battingTeam}) is ${top.name} with ${plural(top.runs, 'run')} off ${plural(top.balls, 'ball')} (${plural(top.fours, 'four')}, ${plural(top.sixes, 'six', 'sixes')}).`,
        `${sb.battingTeam} ke top scorer ${top.name} hain: ${plural(top.runs, 'run')} (${plural(top.balls, 'ball')}, ${plural(top.fours, 'four')}, ${plural(top.sixes, 'six', 'sixes')}).`,
        `${sb.battingTeam} के टॉप स्कोरर ${top.name} हैं: ${top.runs} रन (${top.balls} गेंदें, ${top.fours} चौके, ${top.sixes} छक्के)।`,
        language
      ),
      grounded: true,
      refused: false,
      intent: 'top_scorer',
      card: {
        title: 'Top Scorer',
        bigStat: `${top.runs} (${top.balls})`,
        subtitle: `${top.name} · ${plural(top.fours, 'four')} · ${plural(top.sixes, 'six', 'sixes')} · SR ${top.strikeRate.toFixed(1)}`,
        bars: top3.map((b) => ({ label: b.name, value: b.runs, max: maxR, suffix: ' r' })),
      },
      followUps: ['Second top scorer?', 'Most sixes?', 'Best bowler?'],
      scope,
    };
  }

  // Most economical bowler
  if (/\b(most economical|best economy|lowest economy|sabse sasta bowler)\b/i.test(q)) {
    const econ = [...facts.topBowlers].filter((b) => b.legalBalls >= 1).sort((a, b) => a.economy - b.economy)[0];
    if (!econ) return { answer: 'No legal deliveries bowled yet.', grounded: true, refused: true, intent: 'economical_bowler', scope };
    return {
      answer: `Most economical bowler is ${econ.name} with economy ${econ.economy.toFixed(2)} (${econ.wickets}/${econ.runsConceded} in ${econ.overs} overs).`,
      grounded: true,
      refused: false,
      intent: 'economical_bowler',
      card: {
        title: 'Most Economical',
        bigStat: econ.economy.toFixed(2),
        subtitle: `${econ.name} · ${econ.wickets}/${econ.runsConceded} (${econ.overs} ov)`,
      },
      followUps: ['Best bowler?', 'Last wicket?'],
      scope,
    };
  }

  // Best bowler / most wickets
  if (/\b(most wickets|top bowler|best bowler|leading wicket|who took the most wickets|sabse zyada wicket)\b/i.test(q)) {
    const bw = facts.topBowlers[0];
    if (!bw) return { answer: REFUSAL_MESSAGE, grounded: true, refused: true, intent: 'top_bowler', scope };
    const top3 = facts.topBowlers.slice(0, 3);
    const maxW = Math.max(1, top3[0]?.wickets || 1);
    return {
      answer: wrapLang(
        `The leading bowler in the current innings is ${bw.name} with ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} for ${bw.runsConceded} runs in ${bw.overs} overs (econ ${bw.economy.toFixed(2)}).`,
        `Abhi best bowler ${bw.name} hain: ${bw.wickets}/${bw.runsConceded} (${bw.overs} overs, econ ${bw.economy.toFixed(2)}).`,
        `अभी सर्वश्रेष्ठ गेंदबाज ${bw.name} हैं: ${bw.wickets}/${bw.runsConceded} (${bw.overs} ओवर, इकॉनमी ${bw.economy.toFixed(2)})।`,
        language
      ),
      grounded: true,
      refused: false,
      intent: 'top_bowler',
      card: {
        title: 'Best Bowler',
        bigStat: `${bw.wickets}/${bw.runsConceded}`,
        subtitle: `${bw.name} · ${bw.overs} ov · Econ ${bw.economy.toFixed(2)}`,
        bars: top3.map((b) => ({ label: b.name, value: b.wickets, max: maxW, suffix: ' w' })),
      },
      followUps: ['Most economical bowler?', 'Last wicket?'],
      scope,
    };
  }

  // Turning point / biggest over / most expensive over
  if (/\b(turning point|biggest over|most expensive over|highest over|sabse bada over)\b/i.test(q)) {
    if (!facts.biggestOver) return { answer: 'No over data yet.', grounded: true, refused: true, intent: 'biggest_over', scope };
    const overBars = Object.entries(facts.overStats)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .slice(-8)
      .map(([ov, s]) => ({ label: `O${ov}`, value: s.runs, max: Math.max(1, facts.biggestOver!.runs), suffix: ' r' }));
    return {
      answer: `Biggest over so far is Over ${facts.biggestOver.over} with ${plural(facts.biggestOver.runs, 'run')} (${plural(facts.biggestOver.wickets, 'wicket')}).`,
      grounded: true,
      refused: false,
      intent: 'biggest_over',
      card: {
        title: 'Biggest Over',
        bigStat: plural(facts.biggestOver.runs, 'run'),
        subtitle: `Over ${facts.biggestOver.over} · ${plural(facts.biggestOver.wickets, 'wicket')}`,
        bars: overBars,
      },
      followUps: ['Last 5 overs runs?', 'Most sixes?'],
      scope,
    };
  }

  // Last 5 overs runs
  if (/\b(last 5 overs|last five overs|pichle 5 over)\b/i.test(q)) {
    return {
      answer: wrapLang(
        `In the last 5 overs, ${sb.battingTeam} scored ${facts.last5OversRuns} runs.`,
        `Pichle 5 overs me ${sb.battingTeam} ne ${facts.last5OversRuns} runs banaye.`,
        `पिछले 5 ओवर में ${sb.battingTeam} ने ${facts.last5OversRuns} रन बनाए।`,
        language
      ),
      grounded: true,
      refused: false,
      intent: 'last_5_overs',
      card: {
        title: 'Last 5 Overs',
        bigStat: `${facts.last5OversRuns} runs`,
        subtitle: `${sb.battingTeam} · CRR ${sb.runRate.toFixed(2)}`,
      },
      followUps: ['Projected score?', 'Biggest over?'],
      scope,
    };
  }

  // Last 10 balls summary
  if (/\b(last 10 balls|last ten balls|pichli 10 ball)\b/i.test(q)) {
    const runs10 = facts.last10Balls.reduce((s, b) => s + b.runs, 0);
    const wkts10 = facts.last10Balls.filter((b) => b.wicket).length;
    const seq = facts.last10Balls.map((b) => (b.wicket ? 'W' : b.extraType === 'wide' ? 'WD' : b.extraType === 'no-ball' ? 'NB' : String(b.runs))).join(' ');
    return {
      answer: `Last ${facts.last10Balls.length} deliveries: ${runs10} runs, ${wkts10} wicket${wkts10 === 1 ? '' : 's'} [${seq}].`,
      grounded: true,
      refused: false,
      intent: 'last_10_balls',
      card: {
        title: 'Last 10 Deliveries',
        bigStat: `${runs10}/${wkts10}`,
        subtitle: seq || '—',
      },
      followUps: ['Last 5 overs runs?', 'Last wicket?'],
      scope,
    };
  }

  // Balls since last boundary / wicket
  if (/\b(since last boundary|balls since boundary|last boundary)\b/i.test(q)) {
    if (facts.ballsSinceLastBoundary === null) {
      return { answer: 'No boundary (4 or 6) has been hit in this innings yet.', grounded: true, refused: false, intent: 'since_boundary', scope };
    }
    return {
      answer: `${facts.ballsSinceLastBoundary} legal ball${facts.ballsSinceLastBoundary === 1 ? '' : 's'} since the last boundary.`,
      grounded: true,
      refused: false,
      intent: 'since_boundary',
      card: { title: 'Since Last Boundary', bigStat: `${facts.ballsSinceLastBoundary} balls`, subtitle: 'Legal deliveries' },
      followUps: ['Most fours?', 'Most sixes?'],
      scope,
    };
  }

  if (/\b(since last wicket|balls since wicket)\b/i.test(q)) {
    if (facts.ballsSinceLastWicket === null) {
      return { answer: 'No wicket has fallen in this innings yet.', grounded: true, refused: false, intent: 'since_wicket', scope };
    }
    return {
      answer: `${facts.ballsSinceLastWicket} legal ball${facts.ballsSinceLastWicket === 1 ? '' : 's'} since the last wicket.`,
      grounded: true,
      refused: false,
      intent: 'since_wicket',
      card: { title: 'Since Last Wicket', bigStat: `${facts.ballsSinceLastWicket} balls`, subtitle: 'Legal deliveries' },
      followUps: ['Last wicket?', 'Partnership?'],
      scope,
    };
  }

  // Projected score at CRR (explicitly labeled as projection!)
  if (/\b(projected score|projection|par score|kitna score banega)\b/i.test(q)) {
    if (facts.projectedScore === null) {
      return { answer: 'Not enough legal balls bowled yet to calculate a projection.', grounded: true, refused: true, intent: 'projection', scope };
    }
    return {
      answer: `Projection (not guaranteed): at the current run rate of ${sb.runRate.toFixed(2)}, ${sb.battingTeam} are projected to finish around ${facts.projectedScore} in ${sb.oversLimit} overs.`,
      grounded: true,
      refused: false,
      intent: 'projection',
      card: {
        title: 'Projected Score (Est.)',
        bigStat: `~${facts.projectedScore}`,
        subtitle: `Projection at CRR ${sb.runRate.toFixed(2)} — not a fact`,
      },
      followUps: ['Current run rate?', 'Last 5 overs runs?'],
      scope,
    };
  }

  // Wickets in hand
  if (/\b(wickets in hand|wickets left|kitne wicket bache)\b/i.test(q)) {
    return {
      answer: `${sb.battingTeam} have ${facts.wicketsInHand} wicket${facts.wicketsInHand === 1 ? '' : 's'} in hand (${sb.totalRuns}/${sb.totalWickets}).`,
      grounded: true,
      refused: false,
      intent: 'wickets_in_hand',
      card: { title: 'Wickets in Hand', bigStat: `${facts.wicketsInHand}`, subtitle: `${sb.totalRuns}/${sb.totalWickets} (${sb.oversCompleted} ov)` },
      followUps: ['Runs needed?', 'Last wicket?'],
      scope,
    };
  }

  // Most sixes / fours
  if (/\b(most six(?:es)?|most 6s|biggest hitter|maximum sixes|sabse zyada six|jyada chakka)\b/i.test(q)) {
    if (!facts.mostSixes) {
      return { answer: 'No sixes have been hit in the current innings yet.', grounded: true, refused: false, intent: 'most_sixes', scope };
    }
    return {
      answer: `${facts.mostSixes.name} has hit the most sixes with ${plural(facts.mostSixes.sixes, 'six', 'sixes')}. Overall, ${plural(facts.totalSixes, 'six', 'sixes')} ${facts.totalSixes === 1 ? 'has' : 'have'} been hit so far.`,
      grounded: true,
      refused: false,
      intent: 'most_sixes',
      card: { title: 'Most Sixes', bigStat: plural(facts.mostSixes.sixes, 'six', 'sixes'), subtitle: `${facts.mostSixes.name} · Team total: ${facts.totalSixes}` },
      followUps: ['Most fours?', 'Top scorer?'],
      scope,
    };
  }

  if (/\b(most fours?|most 4s|boundaries|sabse zyada four|jyada chauka)\b/i.test(q)) {
    if (!facts.mostFours) {
      return { answer: `So far there have been ${plural(facts.totalFours, 'four')} and ${plural(facts.totalSixes, 'six', 'sixes')} in this innings.`, grounded: true, refused: false, intent: 'most_fours', scope };
    }
    return {
      answer: `${facts.mostFours.name} has hit the most fours with ${plural(facts.mostFours.fours, 'four')}. Overall: ${plural(facts.totalFours, 'four')} and ${plural(facts.totalSixes, 'six', 'sixes')}.`,
      grounded: true,
      refused: false,
      intent: 'most_fours',
      card: { title: 'Most Fours', bigStat: plural(facts.mostFours.fours, 'four'), subtitle: `${facts.mostFours.name} · Team total: ${facts.totalFours}` },
      followUps: ['Most sixes?', 'Top scorer?'],
      scope,
    };
  }

  // Last wicket
  if (/\b(last wicket|recent wicket|who got out|latest dismissal|aakhri wicket)\b/i.test(q)) {
    if (!facts.lastWicket) {
      return { answer: 'No wickets have fallen in the current innings yet.', grounded: true, refused: false, intent: 'last_wicket', scope };
    }
    return {
      answer: `The last wicket was ${facts.lastWicket.batsman}, ${facts.lastWicket.wicketType || 'out'} bowled by ${facts.lastWicket.bowler} at ${facts.lastWicket.over} overs.`,
      grounded: true,
      refused: false,
      intent: 'last_wicket',
      card: {
        title: 'Last Wicket',
        bigStat: facts.lastWicket.batsman,
        subtitle: `${facts.lastWicket.wicketType || 'out'} b ${facts.lastWicket.bowler} (${facts.lastWicket.over} ov)`,
      },
      followUps: ['Partnership?', 'Best bowler?'],
      scope,
    };
  }

  // Partnership
  if (/\b(partnership|current stand)\b/i.test(q)) {
    return {
      answer: `The current partnership is ${plural(sb.partnership.runs, 'run')} off ${plural(sb.partnership.balls, 'legal ball')} between ${sb.striker?.name || 'N/A'} and ${sb.nonStriker?.name || 'N/A'}.`,
      grounded: true,
      refused: false,
      intent: 'partnership',
      card: { title: 'Current Partnership', bigStat: `${sb.partnership.runs} (${sb.partnership.balls})`, subtitle: `${sb.striker?.name || '—'} & ${sb.nonStriker?.name || '—'}` },
      followUps: ['Top scorer?', 'Last wicket?'],
      scope,
    };
  }

  // Run rate / required run rate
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
      card: {
        title: 'Run Rate',
        bigStat: sb.runRate.toFixed(2),
        subtitle: sb.requiredRunRate !== null ? `Required RR: ${sb.requiredRunRate.toFixed(2)}` : `${sb.totalRuns}/${sb.totalWickets} (${sb.oversCompleted} ov)`,
      },
      followUps: ['Projected score?', 'Runs needed?'],
      scope,
    };
  }

  // Target / runs needed / balls remaining
  if (/\b(target|need to win|chase|runs needed|balls remaining|kitne run chahiye)\b/i.test(q)) {
    if (sb.target === null) {
      return {
        answer: `This is the 1st innings, so there is no target yet. ${sb.battingTeam} are ${sb.totalRuns}/${sb.totalWickets} in ${sb.oversCompleted} overs.`,
        grounded: true,
        refused: false,
        intent: 'target',
        scope,
      };
    }
    return {
      answer: `Target is ${sb.target}. ${sb.battingTeam} are ${sb.totalRuns}/${sb.totalWickets} (${sb.oversCompleted} ov) and need ${plural(sb.runsNeeded ?? 0, 'run')} in ${plural(sb.ballsRemaining ?? 0, 'ball')} (RRR ${sb.requiredRunRate?.toFixed(2) ?? '0.00'}).`,
      grounded: true,
      refused: false,
      intent: 'target',
      card: {
        title: 'Chase Equation',
        bigStat: `${sb.runsNeeded ?? 0} off ${sb.ballsRemaining ?? 0}`,
        subtitle: `Target ${sb.target} · RRR ${sb.requiredRunRate?.toFixed(2) ?? '0.00'}`,
      },
      followUps: ['Wickets in hand?', 'Required run rate?'],
      scope,
    };
  }

  // Crease / batters / bowler
  if (/\b(batting|crease|batsman|batsmen|batter|on strike|who is batting|bowler|bowling)\b/i.test(q)) {
    const strikerStr = sb.striker ? `${sb.striker.name} (${sb.striker.runs} off ${sb.striker.balls})` : 'N/A';
    const nonStrikerStr = sb.nonStriker ? `${sb.nonStriker.name} (${sb.nonStriker.runs} off ${sb.nonStriker.balls})` : 'N/A';
    const bowlerStr = sb.currentBowler ? `${sb.currentBowler.name} (${sb.currentBowler.wickets}/${sb.currentBowler.runsConceded} in ${sb.currentBowler.overs} ov)` : 'N/A';
    return {
      answer: `At the crease: ${strikerStr}* and ${nonStrikerStr}. Current bowler: ${bowlerStr}.`,
      grounded: true,
      refused: false,
      intent: 'crease',
      followUps: ['Partnership?', 'Top scorer?'],
      scope,
    };
  }

  // Extras
  if (/\b(extra|extras|wide|wides|no-ball|no ball)\b/i.test(q)) {
    return {
      answer: `Extras in the current innings total ${sb.extras.total} (${plural(sb.extras.wides, 'wide')}, ${plural(sb.extras.noBalls, 'no-ball')}).`,
      grounded: true,
      refused: false,
      intent: 'extras',
      card: { title: 'Extras', bigStat: String(sb.extras.total), subtitle: `WD ${sb.extras.wides} · NB ${sb.extras.noBalls}` },
      scope,
    };
  }

  // Score summary
  if (/\b(score|scorecard|match status|what is happening|update|summary|overs?|wickets?|kya chal raha)\b/i.test(q)) {
    const reqPart = sb.target !== null ? ` Target: ${sb.target}, RRR: ${sb.requiredRunRate?.toFixed(2) ?? 'N/A'}.` : '';
    const top = facts.topScorers[0];
    const topPart = top ? ` Top scorer: ${top.name} (${top.runs} off ${top.balls}).` : '';
    return {
      answer: `${sb.battingTeam} are ${sb.totalRuns}/${sb.totalWickets} after ${sb.oversCompleted} overs (CRR ${sb.runRate.toFixed(2)}).${reqPart}${topPart}`,
      grounded: true,
      refused: false,
      intent: 'score',
      card: {
        title: `${sb.battingTeam}`,
        bigStat: `${sb.totalRuns}/${sb.totalWickets}`,
        subtitle: `${sb.oversCompleted} ov · CRR ${sb.runRate.toFixed(2)}`,
      },
      followUps: ['Top scorer?', 'Best bowler?', 'Last 5 overs runs?'],
      scope,
    };
  }

  return {
    answer: wrapLang(
      REFUSAL_MESSAGE,
      'Mere paas is match ka ye data nahi hai. Main sirf stored ball-by-ball aur scorecard data se hi jawab de sakta hoon.',
      'मेरे पास इस मैच का यह डेटा नहीं है। मैं केवल संग्रहीत बॉल-दर-बॉल और स्कोरकार्ड डेटा से ही उत्तर दे सकता हूँ।',
      language
    ),
    grounded: true,
    refused: true,
    intent: 'unknown_refusal',
    scope,
  };
}

export async function answerMatchQuestion(
  question: string,
  meta: MatchMeta,
  cycleBalls: BallRecord[],
  language: AskLanguage = 'english'
): Promise<{
  answer: string;
  refused: boolean;
  factsUsed: string;
  card?: AnswerCard;
  followUps?: string[];
  scope: string;
}> {
  const facts = computeMatchFacts(meta, cycleBalls);
  const deterministic = buildDeterministicAnswer(question, facts, language);

  if (deterministic.refused) {
    return {
      answer: deterministic.answer,
      refused: true,
      factsUsed: deterministic.intent,
      scope: deterministic.scope,
    };
  }

  // Only call LLM for English phrasing (or when API key present), verifying all numbers stay exact
  const phrased = await callGroundedLlm({
    systemPrompt:
      'You are Krikbuzz Live assistant. Rephrase the provided verified match fact into ONE concise, natural sentence. STRICT RULES: (1) Use ONLY the exact numbers, players, and facts provided below. (2) NEVER add, guess, or invent any stat. (3) If data is missing, say you do not have that data.',
    userPrompt: `Language: ${language}\nUser question: ${JSON.stringify(question)}\nVerified fact: ${deterministic.answer}`,
    maxTokens: 90,
    timeoutMs: 3000,
  });

  if (!phrased) {
    return {
      answer: deterministic.answer,
      refused: false,
      factsUsed: deterministic.intent,
      card: deterministic.card,
      followUps: deterministic.followUps,
      scope: deterministic.scope,
    };
  }

  const requiredNumbers = deterministic.answer.match(/\d+(\.\d+)?/g) || [];
  const preservesAllNumbers = requiredNumbers.every((n) => phrased.includes(n));
  if (!preservesAllNumbers) {
    return {
      answer: deterministic.answer,
      refused: false,
      factsUsed: deterministic.intent,
      card: deterministic.card,
      followUps: deterministic.followUps,
      scope: deterministic.scope,
    };
  }

  return {
    answer: phrased,
    refused: false,
    factsUsed: deterministic.intent,
    card: deterministic.card,
    followUps: deterministic.followUps,
    scope: deterministic.scope,
  };
}
