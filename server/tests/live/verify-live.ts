/**
 * Live deployment verification script.
 * Usage:
 *   BASE_URL=https://your-krikbuzz.onrender.com npm run test:live
 */
import WebSocket from 'ws';

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3001').replace(/\/+$/, '');
const WS_URL = BASE_URL.replace(/^http/, 'ws');
const CLIENT_COUNT = Number(process.env.CLIENT_COUNT || 50);

async function run() {
  console.log(`[verify-live] Target: ${BASE_URL}`);

  // 1. Health check
  const healthResp = await fetch(`${BASE_URL}/api/health`);
  const health = await healthResp.json();
  if (healthResp.status !== 200 || health.status !== 'ok') {
    throw new Error(`Health check failed: ${healthResp.status} ${JSON.stringify(health)}`);
  }
  console.log('[verify-live] Health OK:', health);

  // 2. Check demo match
  const matchesResp = await fetch(`${BASE_URL}/api/matches`);
  const matches = await matchesResp.json();
  const demo = Array.isArray(matches) ? matches.find((m: { id: string }) => m.id === 'demo') : null;
  if (!demo) {
    throw new Error('Demo match not found in /api/matches');
  }
  console.log(`[verify-live] Demo match live: lastSeq=${demo.lastSeq}, cycle=${demo.currentCycle}, inn=${demo.currentInnings}`);

  // 3. Open 50 simultaneous WebSocket clients from current lastSeq
  const since = Math.max(0, Number(demo.lastSeq) - 2);
  console.log(`[verify-live] Connecting ${CLIENT_COUNT} simultaneous WS clients with since=${since}...`);

  const sockets = await Promise.all(
    Array.from({ length: CLIENT_COUNT }, (_, idx) => {
      return new Promise<{ ws: WebSocket; received: number[]; firstLiveAt?: number }>((resolve, reject) => {
        const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${since}`);
        const entry: { ws: WebSocket; received: number[]; firstLiveAt?: number } = { ws, received: [] };
        ws.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'ball') {
            entry.received.push(msg.seq);
            if (msg.seq > demo.lastSeq && !entry.firstLiveAt) {
              entry.firstLiveAt = Date.now();
            }
          }
        });
        ws.once('open', () => resolve(entry));
        ws.once('error', (err) => reject(new Error(`Client #${idx} failed: ${err.message}`)));
      });
    })
  );

  console.log(`[verify-live] All ${sockets.length} clients connected! Waiting up to 8s for next live ball...`);

  await new Promise<void>((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const gotLive = sockets.filter((s) => s.firstLiveAt !== undefined);
      if (gotLive.length === sockets.length) {
        clearInterval(timer);
        const times = gotLive.map((s) => s.firstLiveAt!);
        const spreadMs = Math.max(...times) - Math.min(...times);
        console.log(`[verify-live] ALL ${sockets.length} clients received the live ball! Fan-out spread: ${spreadMs}ms`);
        if (spreadMs > 1000) {
          reject(new Error(`Fan-out spread exceeded 1000ms: ${spreadMs}ms`));
          return;
        }
        resolve();
      } else if (Date.now() - start > 10_000) {
        clearInterval(timer);
        reject(new Error(`Only ${gotLive.length}/${sockets.length} clients received a live ball within 10s`));
      }
    }, 50);
  });

  // Cleanup
  for (const s of sockets) {
    s.ws.close();
  }

  // 4. Test REST balls replay
  const replayResp = await fetch(`${BASE_URL}/api/matches/demo/balls?since=${since}`);
  const replayData = await replayResp.json();
  const seqs = replayData.balls.map((b: { seq: number }) => b.seq);
  const strictlyIncreasing = seqs.every((v: number, i: number) => (i === 0 ? v > since : v > seqs[i - 1]));
  if (!strictlyIncreasing) {
    throw new Error(`Replay seqs not strictly increasing: ${JSON.stringify(seqs)}`);
  }
  console.log(`[verify-live] REST replay verified (${seqs.length} balls strictly ordered).`);
  console.log('[verify-live] ALL LIVE CHECKS PASSED!');
}

run().catch((err) => {
  console.error('[verify-live] FAILED:', err);
  process.exit(1);
});
