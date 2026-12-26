import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    log: process.env.PRISMA_LOG === 'query' ? ['query', 'error', 'warn'] : ['error', 'warn'],
  });

// Reuse single PrismaClient instance across module reloads in all environments
globalForPrisma.prisma = prisma;

/**
 * Checks whether the configured DATABASE_URL targets PostgreSQL (vs SQLite test DB).
 * Never logs or exposes the connection string.
 */
export function isPostgresDatabase(): boolean {
  const url = (process.env.DATABASE_URL || '').trim().toLowerCase();
  return url.startsWith('postgres://') || url.startsWith('postgresql://');
}
