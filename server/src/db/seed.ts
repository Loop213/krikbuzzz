import bcrypt from 'bcryptjs';
import { prisma } from './prisma.js';
import { env } from '../config/env.js';

export interface PlayerConfig {
  name: string;
  role: 'batsman' | 'bowler' | 'all-rounder' | 'wicket-keeper';
  battingOrder: number;
}

export const DEMO_TEAM_A = {
  name: 'Mumbai Mavericks',
  short: 'MUM',
  color: '#10b981',
  players: [
    'R. Sharma',
    'I. Kishan',
    'S. Yadav',
    'T. Varma',
    'H. Pandya',
    'T. David',
    'R. Jadeja',
    'J. Bumrah',
    'G. Coetzee',
    'P. Chawla',
    'M. Siraj',
  ],
  roster: [
    { name: 'R. Sharma', role: 'batsman', battingOrder: 1 },
    { name: 'I. Kishan', role: 'wicket-keeper', battingOrder: 2 },
    { name: 'S. Yadav', role: 'batsman', battingOrder: 3 },
    { name: 'T. Varma', role: 'batsman', battingOrder: 4 },
    { name: 'H. Pandya', role: 'all-rounder', battingOrder: 5 },
    { name: 'T. David', role: 'batsman', battingOrder: 6 },
    { name: 'R. Jadeja', role: 'all-rounder', battingOrder: 7 },
    { name: 'J. Bumrah', role: 'bowler', battingOrder: 8 },
    { name: 'G. Coetzee', role: 'bowler', battingOrder: 9 },
    { name: 'P. Chawla', role: 'bowler', battingOrder: 10 },
    { name: 'M. Siraj', role: 'bowler', battingOrder: 11 },
  ] satisfies PlayerConfig[],
};

export const DEMO_TEAM_B = {
  name: 'Bengaluru Titans',
  short: 'BLR',
  color: '#3b82f6',
  players: [
    'V. Kohli',
    'F. du Plessis',
    'R. Patidar',
    'G. Maxwell',
    'C. Green',
    'D. Karthik',
    'W. Hasaranga',
    'M. Shami',
    'J. Hazlewood',
    'Y. Dayal',
    'K. Sharma',
  ],
  roster: [
    { name: 'V. Kohli', role: 'batsman', battingOrder: 1 },
    { name: 'F. du Plessis', role: 'batsman', battingOrder: 2 },
    { name: 'R. Patidar', role: 'batsman', battingOrder: 3 },
    { name: 'G. Maxwell', role: 'all-rounder', battingOrder: 4 },
    { name: 'C. Green', role: 'all-rounder', battingOrder: 5 },
    { name: 'D. Karthik', role: 'wicket-keeper', battingOrder: 6 },
    { name: 'W. Hasaranga', role: 'all-rounder', battingOrder: 7 },
    { name: 'M. Shami', role: 'bowler', battingOrder: 8 },
    { name: 'J. Hazlewood', role: 'bowler', battingOrder: 9 },
    { name: 'Y. Dayal', role: 'bowler', battingOrder: 10 },
    { name: 'K. Sharma', role: 'bowler', battingOrder: 11 },
  ] satisfies PlayerConfig[],
};

export async function ensureSeedData(): Promise<void> {
  // 1. Seed primary admin user idempotently from env as super_admin
  if (env.adminEmail && env.adminPassword) {
    const existingAdmin = await prisma.user.findUnique({
      where: { email: env.adminEmail },
    });

    if (!existingAdmin) {
      const passwordHash = await bcrypt.hash(env.adminPassword, 10);
      await prisma.user.create({
        data: {
          email: env.adminEmail,
          name: env.adminName,
          passwordHash,
          role: 'super_admin',
        },
      });
      console.log(`[seed] Created super_admin user: ${env.adminEmail}`);
    } else {
      const passwordMatches = await bcrypt.compare(env.adminPassword, existingAdmin.passwordHash);
      const needsRoleUpgrade = existingAdmin.role !== 'super_admin';
      if (needsRoleUpgrade || !passwordMatches || existingAdmin.isBanned) {
        const updateData: { role: string; isBanned: boolean; passwordHash?: string } = {
          role: 'super_admin',
          isBanned: false,
        };
        if (!passwordMatches) {
          updateData.passwordHash = await bcrypt.hash(env.adminPassword, 10);
        }
        await prisma.user.update({
          where: { id: existingAdmin.id },
          data: updateData,
        });
        console.log(`[seed] Synced super_admin role/password from env for: ${env.adminEmail}`);
      }
    }
  }

  // 1b. Seed a safe Demo Fan account for quick reviewer/demo testing (role strictly "fan")
  const demoFanEmail = 'fan@krikbuzz.live';
  const existingFan = await prisma.user.findUnique({ where: { email: demoFanEmail } });
  if (!existingFan) {
    const fanHash = await bcrypt.hash('DemoFan123!', 10);
    await prisma.user.create({
      data: {
        email: demoFanEmail,
        name: 'Demo Fan',
        passwordHash: fanHash,
        role: 'fan',
      },
    });
    console.log(`[seed] Created demo fan user: ${demoFanEmail}`);
  }

  // 2. Seed default TeamConfig rows idempotently
  for (const team of [DEMO_TEAM_A, DEMO_TEAM_B]) {
    await prisma.teamConfig.upsert({
      where: { name: team.name },
      update: {},
      create: {
        name: team.name,
        shortName: team.short,
        color: team.color,
        playersJson: JSON.stringify(team.roster),
        isDefault: true,
      },
    });
  }

  // 3. Seed demo match idempotently — never overwrite lastSeq/currentCycle/currentInnings
  const existingDemo = await prisma.match.findUnique({
    where: { id: 'demo' },
  });

  if (!existingDemo) {
    await prisma.match.create({
      data: {
        id: 'demo',
        title: `${DEMO_TEAM_A.name} vs ${DEMO_TEAM_B.name} · T20 Live`,
        teamA: DEMO_TEAM_A.name,
        teamB: DEMO_TEAM_B.name,
        teamAShort: DEMO_TEAM_A.short,
        teamBShort: DEMO_TEAM_B.short,
        teamAColor: DEMO_TEAM_A.color,
        teamBColor: DEMO_TEAM_B.color,
        teamAPlayers: JSON.stringify(DEMO_TEAM_A.players),
        teamBPlayers: JSON.stringify(DEMO_TEAM_B.players),
        oversLimit: 20,
        status: 'live',
        currentCycle: 1,
        currentInnings: 1,
        lastSeq: 0,
      },
    });
    console.log('[seed] Created demo match (id: demo)');
  }
}

const isDirectRun = process.argv[1]?.includes('seed');
if (isDirectRun) {
  ensureSeedData()
    .then(async () => {
      console.log('[seed] Seed complete.');
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error('[seed] Failed:', err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
