import dotenv from 'dotenv';

dotenv.config();

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

const rawJwtSecret = process.env.JWT_SECRET;
if (isProd && (!rawJwtSecret || rawJwtSecret.includes('change-me'))) {
  console.warn('[WARN] JWT_SECRET is not set or uses a default value in production. Set a strong secret!');
}

export const env = {
  nodeEnv,
  isProd,
  port: Number(process.env.PORT || 3001),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: rawJwtSecret || 'dev-krikbuzz-jwt-secret-change-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase().trim(),
  adminPassword: process.env.ADMIN_PASSWORD || 'ChangeMeAdmin123!',
  adminName: process.env.ADMIN_NAME || 'Krikbuzz Admin',
  aiProvider: (process.env.AI_PROVIDER || 'gemini').toLowerCase().trim(),
  aiApiKey: (process.env.AI_API_KEY || process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || '').trim(),
  aiModel: (process.env.AI_MODEL || '').trim(),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  simulatorIntervalMs: Math.max(250, Number(process.env.SIMULATOR_INTERVAL_MS || 2500)),
  simulatorAutoStart: (process.env.SIMULATOR_AUTO_START || 'true').toLowerCase() !== 'false',
  redisUrl: (process.env.REDIS_URL || '').trim(),
};
