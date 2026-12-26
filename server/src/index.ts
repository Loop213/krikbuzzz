import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { prisma } from './db/prisma.js';
import { ensureSeedData } from './db/seed.js';
import { wsHub } from './services/wsHub.js';
import { matchSimulator } from './services/simulator.js';
import { startAnnouncementScheduler, stopAnnouncementScheduler } from './services/scheduler.js';

async function main() {
  await ensureSeedData();

  const app = createApp();
  const server = http.createServer(app);

  wsHub.attach(server);
  startAnnouncementScheduler();

  server.listen(env.port, '0.0.0.0', () => {
    console.log(`[krikbuzz] HTTP + WS server listening on http://0.0.0.0:${env.port}`);
    console.log(`[krikbuzz] WebSocket endpoint: ws://localhost:${env.port}/ws?matchId=demo&since=0`);
    console.log(
      `[krikbuzz] AI mode: ${env.aiApiKey ? `${env.aiProvider} (enabled)` : 'deterministic template fallback (no API key)'}`
    );

    if (env.simulatorAutoStart) {
      matchSimulator.start('demo', env.simulatorIntervalMs);
      console.log(`[krikbuzz] Demo match simulator running every ${env.simulatorIntervalMs}ms`);
    }
  });

  const shutdown = async () => {
    console.log('[krikbuzz] Shutting down gracefully...');
    stopAnnouncementScheduler();
    matchSimulator.stopAll();
    await wsHub.close();
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch(async (err) => {
  console.error('[krikbuzz] Fatal startup error:', err);
  await prisma.$disconnect();
  process.exit(1);
});
