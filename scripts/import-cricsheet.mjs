import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT_DIR, 'data', 'cricsheet', 'raw');
const EXTRACT_DIR = path.join(RAW_DIR, 'extracted');
const LICENSE_TARGET = path.join(ROOT_DIR, 'data', 'cricsheet', 'LICENSE.txt');

export const CRICSHEET_SOURCES = {
  ipl: {
    label: 'IPL',
    url: 'https://cricsheet.org/downloads/ipl_json.zip',
    zipName: 'ipl_json.zip',
  },
  t20i: {
    label: 'T20I',
    url: 'https://cricsheet.org/downloads/t20s_male_json.zip',
    zipName: 't20s_male_json.zip',
  },
  odi: {
    label: 'ODI',
    url: 'https://cricsheet.org/downloads/odis_male_json.zip',
    zipName: 'odis_male_json.zip',
  },
  test: {
    label: 'Test',
    url: 'https://cricsheet.org/downloads/tests_male_json.zip',
    zipName: 'tests_male_json.zip',
  },
};

function defaultFromDate() {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

function formatOvers(legalBalls) {
  const ov = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${ov}.${rem}`;
}

function mapExtraType(extras) {
  if (!extras || typeof extras !== 'object') return null;
  if (extras.wides) return 'wide';
  if (extras.noballs) return 'no-ball';
  if (extras.byes) return 'bye';
  if (extras.legbyes) return 'leg-bye';
  if (extras.penalty) return 'penalty';
  return null;
}

function buildResultText(info) {
  const outcome = info?.outcome;
  if (!outcome) return 'No result';
  if (outcome.winner) {
    if (outcome.by?.runs) return `${outcome.winner} won by ${outcome.by.runs} runs`;
    if (outcome.by?.wickets) return `${outcome.winner} won by ${outcome.by.wickets} wickets`;
    return `${outcome.winner} won`;
  }
  if (outcome.result) return String(outcome.result);
  return 'No result';
}

export function parseCricsheetMatch(json, sourceId, fallbackCompetition = 'T20') {
  if (!json || typeof json !== 'object' || !json.info || !Array.isArray(json.innings)) {
    throw new Error(`Invalid Cricsheet match JSON structure (${sourceId})`);
  }

  const info = json.info;
  const dates = Array.isArray(info.dates) ? info.dates : [];
  const rawDate = dates[0] || json.meta?.created;
  if (!rawDate) throw new Error(`Missing match date (${sourceId})`);
  const matchDate = new Date(`${String(rawDate).slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(matchDate.getTime())) throw new Error(`Invalid match date '${rawDate}' (${sourceId})`);

  const teams = Array.isArray(info.teams) ? info.teams : [];
  if (teams.length < 2) throw new Error(`Missing teams (${sourceId})`);

  const competition = info.event?.name
    ? String(info.event.name)
    : fallbackCompetition === 'ipl'
      ? 'Indian Premier League'
      : fallbackCompetition === 't20i'
        ? "Men's T20 International"
        : String(info.match_type || fallbackCompetition);

  const inningsList = [];
  const ballsList = [];

  for (let innIdx = 0; innIdx < json.innings.length; innIdx++) {
    const inn = json.innings[innIdx];
    const inningsNumber = innIdx + 1;
    const overs = Array.isArray(inn.overs) ? inn.overs : [];

    let totalRuns = 0;
    let totalWickets = 0;
    let legalBalls = 0;

    for (const overObj of overs) {
      const overNum = Number(overObj.over ?? 0) + 1; // 1-indexed for consistency with Krikbuzz
      const deliveries = Array.isArray(overObj.deliveries) ? overObj.deliveries : [];

      for (let dIdx = 0; dIdx < deliveries.length; dIdx++) {
        const d = deliveries[dIdx];
        const runsBatter = Number(d.runs?.batter ?? 0);
        const runsExtras = Number(d.runs?.extras ?? 0);
        const runsTotal = Number(d.runs?.total ?? runsBatter + runsExtras);
        const extraType = mapExtraType(d.extras);
        const isLegal = extraType !== 'wide' && extraType !== 'no-ball';

        totalRuns += runsTotal;
        if (isLegal) legalBalls += 1;

        const wkt = Array.isArray(d.wickets) && d.wickets.length > 0 ? d.wickets[0] : null;
        if (wkt) totalWickets += 1;

        const fielders =
          wkt && Array.isArray(wkt.fielders)
            ? wkt.fielders.map((f) => f?.name).filter(Boolean).join(', ')
            : null;

        ballsList.push({
          inningsNumber,
          over: overNum,
          ball: dIdx + 1,
          batter: String(d.batter || 'Unknown'),
          bowler: String(d.bowler || 'Unknown'),
          nonStriker: String(d.non_striker || 'Unknown'),
          runsBatter,
          runsExtras,
          runsTotal,
          extraType,
          wicketKind: wkt?.kind ? String(wkt.kind) : null,
          playerOut: wkt?.player_out ? String(wkt.player_out) : null,
          fielders: fielders || null,
          cumulativeRuns: totalRuns,
          cumulativeWickets: totalWickets,
        });
      }
    }

    inningsList.push({
      inningsNumber,
      team: String(inn.team || teams[innIdx % 2]),
      totalRuns,
      totalWickets,
      totalOvers: formatOvers(legalBalls),
    });
  }

  return {
    match: {
      sourceId: String(sourceId),
      date: matchDate,
      venue: String(info.venue || 'Unknown Venue'),
      city: info.city ? String(info.city) : null,
      team1: String(teams[0]),
      team2: String(teams[1]),
      tossWinner: info.toss?.winner ? String(info.toss.winner) : null,
      tossDecision: info.toss?.decision ? String(info.toss.decision) : null,
      matchType: String(info.match_type || 'T20'),
      competition,
      winner: info.outcome?.winner ? String(info.outcome.winner) : null,
      resultText: buildResultText(info),
      playerOfMatch:
        Array.isArray(info.player_of_match) && info.player_of_match[0]
          ? String(info.player_of_match[0])
          : null,
    },
    innings: inningsList,
    balls: ballsList,
  };
}

export async function upsertParsedMatch(prisma, parsed) {
  const existing = await prisma.historicalMatch.findUnique({
    where: { sourceId: parsed.match.sourceId },
    select: { id: true },
  });
  if (existing) {
    return { status: 'skipped', ballsCount: 0, matchId: existing.id };
  }

  const created = await prisma.historicalMatch.create({
    data: parsed.match,
    select: { id: true },
  });

  if (parsed.innings.length > 0) {
    await prisma.historicalInnings.createMany({
      data: parsed.innings.map((inn) => ({ ...inn, matchId: created.id })),
    });
  }

  if (parsed.balls.length > 0) {
    // Chunk createMany for SQLite parameter limits & fast Neon batch inserts
    const CHUNK = 500;
    for (let i = 0; i < parsed.balls.length; i += CHUNK) {
      const slice = parsed.balls.slice(i, i + CHUNK);
      await prisma.historicalBall.createMany({
        data: slice.map((b) => ({ ...b, matchId: created.id })),
      });
    }
  }

  return { status: 'imported', ballsCount: parsed.balls.length, matchId: created.id };
}

function safeUnzip(zipPath, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  // List zip entries first and reject any path traversal (zip-slip)
  const listing = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
  const entries = listing.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.includes('..') || entry.includes('\\')) {
      throw new Error(`Unsafe zip entry rejected: ${entry}`);
    }
  }
  execFileSync('unzip', ['-oq', zipPath, '-d', targetDir], { stdio: 'ignore' });
}

async function downloadFile(url, destPath) {
  console.log(`[cricsheet] Downloading ${url} ...`);
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} downloading ${url}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  console.log(`[cricsheet] Saved ${(buf.length / 1024 / 1024).toFixed(2)} MB → ${destPath}`);
}

export async function runImport(options = {}) {
  const force = Boolean(options.force);
  const competitions = (options.competitions || process.env.CRICSHEET_COMPETITIONS || 'ipl,t20i')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((k) => CRICSHEET_SOURCES[k]);
  const fromDateStr = options.fromDate || process.env.CRICSHEET_FROM_DATE || defaultFromDate();
  const fromDateMs = new Date(`${fromDateStr.slice(0, 10)}T00:00:00.000Z`).getTime();
  const maxMatches = Math.max(1, Number(options.maxMatches || process.env.CRICSHEET_MAX_MATCHES || 500));
  const triggeredBy = options.triggeredBy || 'cli';

  const prisma = options.prisma || new PrismaClient();
  const shouldDisconnect = !options.prisma;

  fs.mkdirSync(RAW_DIR, { recursive: true });

  let matchesFound = 0;
  let matchesImported = 0;
  let matchesSkipped = 0;
  let ballsImported = 0;
  let errorsCount = 0;
  const errorSamples = [];

  try {
    for (const compKey of competitions) {
      if (matchesImported >= maxMatches) break;

      const source = CRICSHEET_SOURCES[compKey];
      const zipPath = path.join(RAW_DIR, source.zipName);

      if (!fs.existsSync(zipPath) || force) {
        try {
          await downloadFile(source.url, zipPath);
        } catch (err) {
          console.error(
            `[cricsheet] Download failed for ${compKey}: ${err.message}\n` +
              `[cricsheet] Manual step: download ${source.url} and place it at ${zipPath}`
          );
          errorsCount += 1;
          errorSamples.push(`${source.zipName}: ${err.message}`);
          continue;
        }
      } else {
        console.log(`[cricsheet] Using cached archive: ${zipPath}`);
      }

      const compExtractDir = path.join(EXTRACT_DIR, compKey);
      if (force && fs.existsSync(compExtractDir)) {
        fs.rmSync(compExtractDir, { recursive: true, force: true });
      }
      safeUnzip(zipPath, compExtractDir);

      // Copy original LICENSE.txt if present inside zip
      const extractedLicense = path.join(compExtractDir, 'LICENSE.txt');
      if (fs.existsSync(extractedLicense)) {
        fs.copyFileSync(extractedLicense, LICENSE_TARGET);
      }

      const files = fs
        .readdirSync(compExtractDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse(); // newest numeric Cricsheet IDs first!

      for (const file of files) {
        if (matchesImported >= maxMatches) break;
        const fullPath = path.join(compExtractDir, file);
        const sourceId = `${compKey}_${path.basename(file, '.json')}`;

        try {
          const raw = fs.readFileSync(fullPath, 'utf8');
          const json = JSON.parse(raw);
          const parsed = parseCricsheetMatch(json, sourceId, compKey);

          // Respect date range filter
          if (parsed.match.date.getTime() < fromDateMs) {
            continue;
          }

          matchesFound += 1;
          const result = await upsertParsedMatch(prisma, parsed);
          if (result.status === 'imported') {
            matchesImported += 1;
            ballsImported += result.ballsCount;
            if (matchesImported % 50 === 0) {
              console.log(`[cricsheet] Progress: ${matchesImported} imported, ${ballsImported} balls...`);
            }
          } else {
            matchesSkipped += 1;
          }
        } catch (err) {
          errorsCount += 1;
          if (errorSamples.length < 10) {
            errorSamples.push(`${file}: ${err.message}`);
          }
        }
      }
    }

    const summary = {
      competitions: competitions.join(','),
      fromDate: fromDateStr,
      maxMatches,
      matchesFound,
      matchesImported,
      matchesSkipped,
      ballsImported,
      errorsCount,
      status: 'completed',
      triggeredBy,
      notes: errorSamples.length > 0 ? errorSamples.join(' | ').slice(0, 500) : null,
    };

    await prisma.historicalImportLog.create({ data: summary }).catch(() => {});

    console.log('\n[cricsheet] === Import Summary ===');
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  } finally {
    if (shouldDisconnect) {
      await prisma.$disconnect();
    }
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const force = process.argv.includes('--force');
  runImport({ force })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[cricsheet] Fatal import error:', err);
      process.exit(1);
    });
}
