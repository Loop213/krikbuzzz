import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';
import { predictionsRouter } from './routes/predictions.js';
import { chatRouter } from './routes/chat.js';
import { askRouter } from './routes/ask.js';
import { simulateRouter } from './routes/simulate.js';
import { historyRouter } from './routes/history.js';
import { adminAnalyticsRouter } from './routes/admin/analytics.js';
import { adminMatchesTeamsRouter } from './routes/admin/matchesTeams.js';
import { adminUsersModerationRouter } from './routes/admin/usersModeration.js';
import { adminPredictionsAiSystemRouter } from './routes/admin/predictionsAiSystem.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();

  const rawCors = env.corsOrigin.trim().replace(/^["']|["']$/g, '');
  const corsOrigins =
    rawCors === '' || rawCors === '*'
      ? true
      : rawCors
          .split(',')
          .map((s) => s.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, ''))
          .filter(Boolean);

  app.use(
    cors({
      origin: (requestOrigin, callback) => {
        if (corsOrigins === true || !requestOrigin) {
          callback(null, true);
          return;
        }
        const normalized = requestOrigin.replace(/\/+$/, '');
        if (corsOrigins.includes(normalized)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '5mb' }));

  // Mount public & standard API routes
  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  app.use('/api', matchesRouter);
  app.use('/api', predictionsRouter);
  app.use('/api', chatRouter);
  app.use('/api', askRouter);
  app.use('/api', simulateRouter);
  app.use('/api', historyRouter);

  // Mount advanced admin routes under /api/admin/*
  app.use('/api/admin', adminAnalyticsRouter);
  app.use('/api/admin', adminMatchesTeamsRouter);
  app.use('/api/admin', adminUsersModerationRouter);
  app.use('/api/admin', adminPredictionsAiSystemRouter);

  // Unknown API route -> 404 JSON
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found', code: 'NOT_FOUND' });
  });

  // Serve built frontend static assets (single-service deployment)
  const clientDist = path.resolve(__dirname, '../../dist/client');
  const altClientDist = path.resolve(__dirname, '../client');
  const staticDir = fs.existsSync(clientDist)
    ? clientDist
    : fs.existsSync(altClientDist)
      ? altClientDist
      : null;

  if (staticDir) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api(?:\/|$)|\/ws(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use(errorHandler);

  return app;
}
