import dotenv from 'dotenv';

dotenv.config();

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw || '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

const rawJwtSecret = process.env.JWT_SECRET;
if (isProd && (!rawJwtSecret || rawJwtSecret.includes('change-me'))) {
  console.warn('[WARN] JWT_SECRET is not set or uses a default value in production. Set a strong secret!');
}

export const env = {
  nodeEnv,
  isProd,
  port: clampInt(process.env.PORT, 3001, 1, 65535),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: rawJwtSecret || 'dev-krikbuzz-jwt-secret-change-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase().trim(),
  adminPassword: process.env.ADMIN_PASSWORD || 'ChangeMeAdmin123!',
  adminName: process.env.ADMIN_NAME || 'Krikbuzz Admin',
  aiProvider: (process.env.AI_PROVIDER || 'gemini').toLowerCase().trim(),
  aiApiKey: (process.env.AI_API_KEY || process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || '').trim(),
  aiModel: (process.env.AI_MODEL || '').trim(),
  aiTimeoutMs: clampInt(process.env.AI_TIMEOUT_MS, 3000, 500, 15_000),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  simulatorIntervalMs: clampInt(process.env.SIMULATOR_INTERVAL_MS, 2500, 250, 60_000),
  simulatorAutoStart: (process.env.SIMULATOR_AUTO_START || 'true').toLowerCase() !== 'false',
  simulatorLogPerf: (process.env.SIMULATOR_LOG_PERF || (isProd ? 'true' : 'false')).toLowerCase() === 'true',
  prismaTxTimeoutMs: clampInt(process.env.PRISMA_TX_TIMEOUT_MS, 60_000, 5_000, 120_000),
  prismaTxMaxWaitMs: clampInt(process.env.PRISMA_TX_MAX_WAIT_MS, 10_000, 1_000, 30_000),
  prismaMaxRetries: clampInt(process.env.PRISMA_MAX_RETRIES, 3, 0, 5),
  redisUrl: (process.env.REDIS_URL || '').trim(),
};
