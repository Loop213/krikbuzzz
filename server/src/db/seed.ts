import bcrypt from 'bcryptjs';
import { prisma } from './prisma.js';
import { env } from '../config/env.js';

export const DEMO_TEAM_A = {
  name: 'Mumbai Mavericks',
  short: 'MUM',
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
};

export const DEMO_TEAM_B = {
  name: 'Bengaluru Titans',
  short: 'BLR',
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
};

export async function ensureSeedData(): Promise<void> {
  // 1. Seed admin user idempotently from env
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
          role: 'admin',
        },
      });
      console.log(`[seed] Created admin user: ${env.adminEmail}`);
    } else if (existingAdmin.role !== 'admin') {
      await prisma.user.update({
        where: { id: existingAdmin.id },
        data: { role: 'admin' },
      });
      console.log(`[seed] Ensured admin role for: ${env.adminEmail}`);
    }
  }

  // 2. Seed demo match idempotently — never overwrite lastSeq/currentCycle/currentInnings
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

// Allow standalone CLI execution via `npm run db:seed`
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
