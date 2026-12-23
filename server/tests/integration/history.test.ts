import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/db/prisma.js';
import { ensureSeedData } from '../../src/db/seed.js';
// @ts-expect-error ESM script module without .d.ts
import { parseCricsheetMatch, upsertParsedMatch } from '../../../scripts/import-cricsheet.mjs';

const app = createApp();
const fixturePath = path.resolve(process.cwd(), 'data/cricsheet/fixtures/sample_ipl_match.json');

let matchId = '';

describe('Cricsheet historical data importer & API tests', () => {
  beforeAll(async () => {
    await ensureSeedData();
    await prisma.historicalBall.deleteMany({});
    await prisma.historicalInnings.deleteMany({});
    await prisma.historicalMatch.deleteMany({});
    await prisma.historicalImportLog.deleteMany({});
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('parses fixture match, innings, balls, wicket, wide & no-ball correctly and is idempotent', async () => {
    const raw = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const parsed = parseCricsheetMatch(raw, 'ipl_fixture_1', 'ipl');

    expect(parsed.match.team1).toBe('Mumbai Indians');
    expect(parsed.match.team2).toBe('Royal Challengers Bengaluru');
    expect(parsed.match.winner).toBe('Mumbai Indians');
    expect(parsed.match.competition).toBe('Indian Premier League');
    expect(parsed.innings.length).toBe(2);

    // Innings 1: 4 + 1(wd) + 6 + 2 + 2(1b+1nb) + 0(W) + 1 + 0 = 16 runs, 1 wicket, 6 legal balls (1.0 ov)
    expect(parsed.innings[0].totalRuns).toBe(16);
    expect(parsed.innings[0].totalWickets).toBe(1);
    expect(parsed.innings[0].totalOvers).toBe('1.0');

    // Innings 2: 4 + 1 + 1(lb) + 2 + 0(W) + 0 = 8 runs, 1 wicket, 6 legal balls (1.0 ov)
    expect(parsed.innings[1].totalRuns).toBe(8);
    expect(parsed.innings[1].totalWickets).toBe(1);
    expect(parsed.innings[1].totalOvers).toBe('1.0');

    const first = await upsertParsedMatch(prisma, parsed);
    expect(first.status).toBe('imported');
    expect(first.ballsCount).toBe(14);
    matchId = first.matchId;

    // Second import MUST skip (no duplicates!)
    const second = await upsertParsedMatch(prisma, parsed);
    expect(second.status).toBe('skipped');
    expect(await prisma.historicalMatch.count()).toBe(1);
  });

  it('computes accurate historical scorecard totals matching fixture', async () => {
    const res = await request(app).get(`/api/history/matches/${matchId}/scorecard`);
    expect(res.status).toBe(200);
    expect(res.body.attribution).toBe('Historical data: Cricsheet.org (ODC-BY)');

    const inn1 = res.body.innings[0];
    expect(inn1.totalRuns).toBe(16);
    expect(inn1.totalWickets).toBe(1);
    expect(inn1.extras.wides).toBe(1);
    expect(inn1.extras.noBalls).toBe(1);

    const rohit = inn1.batting.find((b: { name: string }) => b.name === 'R. Sharma');
    expect(rohit.runs).toBe(13); // 4 + 6 + 2 + 1
    expect(rohit.fours).toBe(1);
    expect(rohit.sixes).toBe(1);

    const siraj = inn1.bowling.find((bw: { name: string }) => bw.name === 'M. Siraj');
    expect(siraj.wickets).toBe(1);
    expect(siraj.runs).toBe(16);
  });

  it('filters match list by team/competition/date, respects pagination, returns 404 on unknown match', async () => {
    const res = await request(app).get('/api/history/matches?team=Mumbai&competition=Premier&from=2025-01-01&limit=5&page=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.matches[0].team1).toBe('Mumbai Indians');

    const empty = await request(app).get('/api/history/matches?team=NonExistentTeam');
    expect(empty.status).toBe(200);
    expect(empty.body.total).toBe(0);

    const missing = await request(app).get('/api/history/matches/unknown-id-xyz');
    expect(missing.status).toBe(404);
  });

  it('returns player stats and team stats with explicit imported data scope note', async () => {
    const search = await request(app).get('/api/history/players/search?q=Sharma');
    expect(search.status).toBe(200);
    expect(search.body.players[0].name).toBe('R. Sharma');

    const stats = await request(app).get('/api/history/players/R.%20Sharma/stats');
    expect(stats.status).toBe(200);
    expect(stats.body.batting.runs).toBe(13);
    expect(stats.body.basedOn).toContain('Cricsheet');

    const team = await request(app).get('/api/history/teams/Mumbai%20Indians/stats');
    expect(team.status).toBe(200);
    expect(team.body.played).toBe(1);
    expect(team.body.won).toBe(1);
    expect(team.body.basedOn).toContain('Cricsheet');
  });

  it('answers grounded historical Ask questions and refuses non-imported competitions', async () => {
    const top = await request(app).post('/api/matches/demo/ask').send({
      question: 'Who scored most runs in IPL?',
    });
    expect(top.status).toBe(200);
    expect(top.body.answer).toContain('R. Sharma');
    expect(top.body.answer).toContain('13');
    expect(top.body.answer).toContain('Cricsheet');

    const refused = await request(app).post('/api/matches/demo/ask').send({
      question: 'Who scored most runs in BBL?',
    });
    expect(refused.status).toBe(200);
    expect(refused.body.refused).toBe(true);
  });
});
