#!/usr/bin/env node
/**
 * Real-flow Demo Leaderboard Seeder
 * Creates real fan accounts via POST /api/auth/signup (or logs in if existing)
 * and submits REAL predictions via POST /api/matches/demo/predictions so the
 * leaderboard populates naturally through actual over scoring — NEVER fake DB rows.
 *
 * Usage:
 *   BASE_URL=http://localhost:3001 node scripts/seed-demo-predictions.mjs
 */

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3001').replace(/\/+$/, '');
const DEMO_FANS = [
  { email: 'aarav.fan@krikbuzz.live', name: 'Aarav', password: 'DemoFanPass123!', bucket: '6-10' },
  { email: 'priya.fan@krikbuzz.live', name: 'Priya', password: 'DemoFanPass123!', bucket: '11+' },
  { email: 'rohan.fan@krikbuzz.live', name: 'Rohan', password: 'DemoFanPass123!', bucket: '0-5' },
];

async function getToken(fan) {
  const signup = await fetch(`${BASE_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: fan.email, password: fan.password, name: fan.name }),
  });
  if (signup.ok) return (await signup.json()).token;

  const login = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: fan.email, password: fan.password }),
  });
  if (!login.ok) throw new Error(`Auth failed for ${fan.email}: ${login.status}`);
  return (await login.json()).token;
}

async function main() {
  const sbResp = await fetch(`${BASE_URL}/api/matches/demo/scoreboard`);
  if (!sbResp.ok) throw new Error(`Could not fetch scoreboard: ${sbResp.status}`);
  const sb = await sbResp.json();

  if (!sb.nextPredictionOver) {
    console.log('No prediction over currently open (wait for next innings/cycle).');
    return;
  }

  console.log(`Submitting real predictions for Innings ${sb.innings}, Over ${sb.nextPredictionOver}...`);
  for (const fan of DEMO_FANS) {
    const token = await getToken(fan);
    const resp = await fetch(`${BASE_URL}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        innings: sb.innings,
        over: sb.nextPredictionOver,
        bucket: fan.bucket,
      }),
    });
    const body = await resp.json().catch(() => ({}));
    console.log(`  ${fan.name} -> bucket ${fan.bucket}: HTTP ${resp.status}`, resp.ok ? 'OK' : body.error || '');
  }
  console.log('Done! Points will appear automatically after the over completes.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
