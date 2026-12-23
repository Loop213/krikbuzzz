import { prisma } from '../db/prisma.js';

export const CRICSHEET_ATTRIBUTION = 'Historical data: Cricsheet.org (ODC-BY)';

function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export async function getHistoryMeta() {
  const [totalMatches, totalBalls, dateBounds, compRows, lastImport] = await Promise.all([
    prisma.historicalMatch.count(),
    prisma.historicalBall.count(),
    prisma.historicalMatch.aggregate({
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.historicalMatch.groupBy({
      by: ['competition'],
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
    }),
    prisma.historicalImportLog.findFirst({ orderBy: { createdAt: 'desc' } }),
  ]);

  const competitions = compRows.map((c) => ({ name: c.competition, matches: c._count.id }));
  const fromDate = dateBounds._min.date ? dateBounds._min.date.toISOString().slice(0, 10) : null;
  const toDate = dateBounds._max.date ? dateBounds._max.date.toISOString().slice(0, 10) : null;

  const basedOn =
    totalMatches > 0
      ? `${competitions.map((c) => c.name).join(', ')} matches imported from Cricsheet (${fromDate} to ${toDate})`
      : 'No historical matches imported yet';

  return {
    totalMatches,
    totalBalls,
    dateRange: { from: fromDate, to: toDate },
    competitions,
    basedOn,
    attribution: CRICSHEET_ATTRIBUTION,
    lastImport,
  };
}

export async function computeHistoricalScorecard(matchId: string) {
  const [match, inningsRows, balls] = await Promise.all([
    prisma.historicalMatch.findUnique({ where: { id: matchId } }),
    prisma.historicalInnings.findMany({ where: { matchId }, orderBy: { inningsNumber: 'asc' } }),
    prisma.historicalBall.findMany({
      where: { matchId },
      orderBy: [{ inningsNumber: 'asc' }, { over: 'asc' }, { ball: 'asc' }],
    }),
  ]);

  if (!match) return null;

  const inningsScorecards = inningsRows.map((inn) => {
    const innBalls = balls.filter((b) => b.inningsNumber === inn.inningsNumber);

    const batMap = new Map<
      string,
      { name: string; runs: number; balls: number; fours: number; sixes: number; dismissal: string | null; order: number }
    >();
    const bowlMap = new Map<
      string,
      { name: string; legalBalls: number; runs: number; wickets: number; wides: number; noBalls: number }
    >();
    const extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 };
    const fallOfWickets: Array<{ wicket: number; score: number; over: string; playerOut: string }> = [];

    let order = 0;
    let legalBalls = 0;
    let wktCount = 0;

    for (const b of innBalls) {
      let bat = batMap.get(b.batter);
      if (!bat) {
        order += 1;
        bat = { name: b.batter, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null, order };
        batMap.set(b.batter, bat);
      }
      let bowl = bowlMap.get(b.bowler);
      if (!bowl) {
        bowl = { name: b.bowler, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0 };
        bowlMap.set(b.bowler, bowl);
      }

      const isWide = b.extraType === 'wide';
      const isNoBall = b.extraType === 'no-ball';
      const isLegal = !isWide && !isNoBall;

      bat.runs += b.runsBatter;
      if (!isWide) bat.balls += 1;
      if (b.runsBatter === 4) bat.fours += 1;
      if (b.runsBatter === 6) bat.sixes += 1;

      if (isWide) {
        extras.wides += b.runsExtras;
        bowl.wides += 1;
        bowl.runs += b.runsTotal;
      } else if (isNoBall) {
        extras.noBalls += b.runsExtras;
        bowl.noBalls += 1;
        bowl.runs += b.runsTotal;
      } else if (b.extraType === 'bye') {
        extras.byes += b.runsExtras;
      } else if (b.extraType === 'leg-bye') {
        extras.legByes += b.runsExtras;
      } else {
        bowl.runs += b.runsTotal;
      }

      extras.total += b.runsExtras;

      if (isLegal) {
        legalBalls += 1;
        bowl.legalBalls += 1;
      }

      if (b.wicketKind && b.playerOut) {
        wktCount += 1;
        const outBatter = batMap.get(b.playerOut);
        const text =
          b.wicketKind === 'run out'
            ? `run out${b.fielders ? ` (${b.fielders})` : ''}`
            : `${b.wicketKind}${b.fielders ? ` (${b.fielders})` : ''} b ${b.bowler}`;
        if (outBatter) outBatter.dismissal = text;
        if (b.wicketKind !== 'run out') bowl.wickets += 1;
        fallOfWickets.push({
          wicket: wktCount,
          score: b.cumulativeRuns,
          over: formatOvers(legalBalls),
          playerOut: b.playerOut,
        });
      }
    }

    const batting = Array.from(batMap.values())
      .sort((a, b) => a.order - b.order)
      .map((bt) => ({
        name: bt.name,
        runs: bt.runs,
        balls: bt.balls,
        fours: bt.fours,
        sixes: bt.sixes,
        strikeRate: bt.balls > 0 ? Math.round((bt.runs / bt.balls) * 1000) / 10 : 0,
        dismissal: bt.dismissal || 'not out',
      }));

    const bowling = Array.from(bowlMap.values()).map((bw) => ({
      name: bw.name,
      overs: formatOvers(bw.legalBalls),
      runs: bw.runs,
      wickets: bw.wickets,
      wides: bw.wides,
      noBalls: bw.noBalls,
      economy: bw.legalBalls > 0 ? Math.round((bw.runs / (bw.legalBalls / 6)) * 100) / 100 : 0,
    }));

    return {
      inningsNumber: inn.inningsNumber,
      team: inn.team,
      totalRuns: inn.totalRuns,
      totalWickets: inn.totalWickets,
      totalOvers: inn.totalOvers,
      extras,
      batting,
      bowling,
      fallOfWickets,
    };
  });

  return {
    match,
    innings: inningsScorecards,
    attribution: CRICSHEET_ATTRIBUTION,
  };
}

export async function searchHistoricalPlayers(query: string) {
  const q = query.trim();
  if (!q) return [];

  const [batAgg, bowlAgg] = await Promise.all([
    prisma.historicalBall.groupBy({
      by: ['batter'],
      where: { batter: { contains: q } },
      _sum: { runsBatter: true },
      _count: { id: true },
      orderBy: { _sum: { runsBatter: 'desc' } },
      take: 25,
    }),
    prisma.historicalBall.groupBy({
      by: ['bowler'],
      where: { bowler: { contains: q }, wicketKind: { not: null } },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 25,
    }),
  ]);

  const map = new Map<string, { name: string; runs: number; ballsFaced: number; wickets: number }>();
  for (const b of batAgg) {
    map.set(b.batter, {
      name: b.batter,
      runs: b._sum.runsBatter || 0,
      ballsFaced: b._count.id,
      wickets: 0,
    });
  }
  for (const bw of bowlAgg) {
    const existing = map.get(bw.bowler) || { name: bw.bowler, runs: 0, ballsFaced: 0, wickets: 0 };
    existing.wickets = bw._count.id;
    map.set(bw.bowler, existing);
  }

  return Array.from(map.values())
    .sort((a, b) => b.runs - a.runs || b.wickets - a.wickets)
    .slice(0, 20);
}

export async function getHistoricalPlayerStats(playerName: string) {
  const meta = await getHistoryMeta();
  const [batBalls, bowlBalls] = await Promise.all([
    prisma.historicalBall.findMany({
      where: { batter: playerName },
      select: {
        matchId: true,
        inningsNumber: true,
        runsBatter: true,
        extraType: true,
        playerOut: true,
      },
    }),
    prisma.historicalBall.findMany({
      where: { bowler: playerName },
      select: {
        matchId: true,
        runsTotal: true,
        extraType: true,
        wicketKind: true,
      },
    }),
  ]);

  if (batBalls.length === 0 && bowlBalls.length === 0) return null;

  const matchSet = new Set<string>();
  const innScores = new Map<string, number>();
  let totalRuns = 0;
  let ballsFaced = 0;
  let fours = 0;
  let sixes = 0;
  let dismissals = 0;

  for (const b of batBalls) {
    matchSet.add(b.matchId);
    const key = `${b.matchId}:${b.inningsNumber}`;
    innScores.set(key, (innScores.get(key) || 0) + b.runsBatter);
    totalRuns += b.runsBatter;
    if (b.extraType !== 'wide') ballsFaced += 1;
    if (b.runsBatter === 4) fours += 1;
    if (b.runsBatter === 6) sixes += 1;
    if (b.playerOut === playerName) dismissals += 1;
  }

  let highest = 0;
  let fifties = 0;
  let hundreds = 0;
  for (const sc of innScores.values()) {
    if (sc > highest) highest = sc;
    if (sc >= 100) hundreds += 1;
    else if (sc >= 50) fifties += 1;
  }

  const bowlMatchMap = new Map<string, { wickets: number; runs: number }>();
  let legalBowled = 0;
  let runsConceded = 0;
  let wickets = 0;

  for (const b of bowlBalls) {
    matchSet.add(b.matchId);
    const isLegal = b.extraType !== 'wide' && b.extraType !== 'no-ball';
    if (isLegal) legalBowled += 1;
    const countsToBowler = b.extraType !== 'bye' && b.extraType !== 'leg-bye';
    if (countsToBowler) runsConceded += b.runsTotal;
    const isWkt = Boolean(b.wicketKind && b.wicketKind !== 'run out');
    if (isWkt) wickets += 1;

    const m = bowlMatchMap.get(b.matchId) || { wickets: 0, runs: 0 };
    if (isWkt) m.wickets += 1;
    if (countsToBowler) m.runs += b.runsTotal;
    bowlMatchMap.set(b.matchId, m);
  }

  const bestBowl = Array.from(bowlMatchMap.values()).sort(
    (a, b) => b.wickets - a.wickets || a.runs - b.runs
  )[0];

  return {
    name: playerName,
    basedOn: meta.basedOn,
    attribution: CRICSHEET_ATTRIBUTION,
    batting: {
      matches: matchSet.size,
      innings: innScores.size,
      runs: totalRuns,
      ballsFaced,
      highest,
      average: dismissals > 0 ? Math.round((totalRuns / dismissals) * 100) / 100 : null,
      strikeRate: ballsFaced > 0 ? Math.round((totalRuns / ballsFaced) * 1000) / 10 : 0,
      fifties,
      hundreds,
      fours,
      sixes,
    },
    bowling: {
      overs: formatOvers(legalBowled),
      runsConceded,
      wickets,
      bestFigures: bestBowl ? `${bestBowl.wickets}/${bestBowl.runs}` : '0/0',
      economy: legalBowled > 0 ? Math.round((runsConceded / (legalBowled / 6)) * 100) / 100 : 0,
    },
  };
}

export async function getHistoricalTeamStats(teamName: string) {
  const meta = await getHistoryMeta();
  const matches = await prisma.historicalMatch.findMany({
    where: { OR: [{ team1: { contains: teamName } }, { team2: { contains: teamName } }] },
    include: { innings: true },
  });

  if (matches.length === 0) return null;

  let won = 0;
  let lost = 0;
  let highestTotal = 0;
  let lowestTotal = Number.POSITIVE_INFINITY;

  for (const m of matches) {
    const exactTeam = m.team1.toLowerCase().includes(teamName.toLowerCase()) ? m.team1 : m.team2;
    if (m.winner) {
      if (m.winner === exactTeam) won += 1;
      else lost += 1;
    }
    for (const inn of m.innings) {
      if (inn.team === exactTeam) {
        if (inn.totalRuns > highestTotal) highestTotal = inn.totalRuns;
        if (inn.totalRuns < lowestTotal) lowestTotal = inn.totalRuns;
      }
    }
  }

  return {
    team: teamName,
    played: matches.length,
    won,
    lost,
    winPct: matches.length > 0 ? Math.round((won / matches.length) * 1000) / 10 : 0,
    highestTotal: highestTotal || 0,
    lowestTotal: lowestTotal === Number.POSITIVE_INFINITY ? 0 : lowestTotal,
    basedOn: meta.basedOn,
    attribution: CRICSHEET_ATTRIBUTION,
  };
}
