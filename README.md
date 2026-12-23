# Krikbuzz Live

A production-quality real-time cricket match centre featuring **native WebSocket streaming with gap-free reconnect replay**, **live over-runs predictions & idempotent leaderboard scoring**, **rate-limited AI-moderated fan chat**, **grounded AI commentary & Ask the Match**, and a **PWA offline scorecard + Voice Ask bonus**.

Built by **Vivek Kumar** ([github.com/Loop213](https://github.com/Loop213)).

---

## Architecture

```text
                       ┌──────────────────────────────────────────┐
                       │         Single Origin (Port 3001)        │
  Browser / Mobile ───►│                                          │
  (React+Vite+TS+TW)   │  Express REST API (/api/*)               │
  + Service Worker     │  + Static Built Frontend (dist/client)   │
  + WS Auto-Reconnect  │  + Native `ws` Hub (/ws?matchId=&since=) │
                       └──────────────┬───────────────┬───────────┘
                                      │               │
                             ┌────────▼────────┐  ┌───▼───────────────┐
                             │ Ball Simulator  │  │ Optional AI Layer │
                             │ (<=3s, T20 loop │  │ Gemini / Groq     │
                             │ atomic seq +    │  │ + Deterministic   │
                             │ persist first)  │  │ template fallback │
                             └────────┬────────┘  └───────────────────┘
                                      │
                             ┌────────▼────────┐
                             │ PostgreSQL DB   │
                             │ via Prisma ORM  │
                             │ (SQLite dev/    │
                             │  test option)   │
                             └─────────────────┘
```

### Tech Stack
- **Frontend:** React 19, Vite 6, TypeScript, Tailwind CSS v4, Lucide Icons, PWA Service Worker (`sw.js`), Web Speech API voice ask
- **Backend:** Node.js, Express 5, TypeScript, Zod validation
- **Realtime:** Native `ws` WebSocket server attached to the same HTTP server at `/ws`
- **Database:** PostgreSQL with Prisma ORM (`prisma/schema.prisma`) — production Dockerfile targets PostgreSQL. SQLite fallback schema (`prisma/schema.sqlite.prisma`) provided strictly for zero-setup local testing.
- **Auth:** JWT Bearer tokens + `bcryptjs` hashing; `fan` / `admin` RBAC enforced server-side from DB
- **AI (Optional):** Gemini or Groq API via env vars; full deterministic template & fact-only fallback when no API key is configured
- **Deployment:** Single-service multi-stage `Dockerfile` ready for Render / Railway / Fly.io

---

## Local Setup

### 1. Install dependencies
```bash
npm install
cp .env.example .env
```

### 2. Configure PostgreSQL & run migrations
Update `DATABASE_URL` in `.env` (e.g., Neon / Supabase / local Postgres):
```bash
npm run prisma:generate
npm run db:push
npm run db:seed
```

### 3. Start dev servers
```bash
npm run dev
```
- Backend API & WebSocket: `http://localhost:3001` (`ws://localhost:3001/ws?matchId=demo&since=0`)
- Frontend Vite dev server (proxies `/api` and `/ws`): `http://localhost:5173`

### Production Single-Origin Build
```bash
npm run prisma:generate
npm run build
npm start
```

### Running Tests
```bash
# Unit tests (scorecard, prediction scoring, moderation, ask grounding)
npm run test:unit

# Full suite using SQLite test DB (no local Postgres required)
DATABASE_URL="file:./krikbuzz-test.sqlite" npx prisma generate --schema=prisma/schema.sqlite.prisma
DATABASE_URL="file:./krikbuzz-test.sqlite" npx prisma db push --schema=prisma/schema.sqlite.prisma --force-reset --skip-generate
DATABASE_URL="file:./krikbuzz-test.sqlite" SIMULATOR_AUTO_START="false" AI_API_KEY="" npm test
npx prisma generate --schema=prisma/schema.prisma

# Verify a live deployed URL (health + 50 simultaneous WS clients + REST replay)
BASE_URL="https://your-app.onrender.com" npm run test:live
```

---

## Environment Variables

| Variable | Required | Description |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (`postgresql://...`) |
| `JWT_SECRET` | Yes | Long random string used to sign JWTs |
| `ADMIN_EMAIL` | Yes | Seeded admin account email (never creatable via signup) |
| `ADMIN_PASSWORD` | Yes | Seeded admin password |
| `ADMIN_NAME` | No | Display name for seeded admin (default: `Krikbuzz Admin`) |
| `AI_PROVIDER` | No | `gemini` (default) or `groq` |
| `AI_API_KEY` | No | Optional API key; if empty, deterministic templates & fact answers run |
| `AI_MODEL` | No | Optional model override (`gemini-2.0-flash` / `llama-3.1-8b-instant`) |
| `PORT` | No | HTTP + WS server port (default: `3001`) |
| `CORS_ORIGIN` | No | Comma-separated allowed origins (default: `*`) |
| `SIMULATOR_INTERVAL_MS` | No | Ball interval in ms (default: `2500`, min `250`) |
| `SIMULATOR_AUTO_START` | No | `true` / `false` (default: `true`) |
| `REDIS_URL` | No | Optional hook for multi-instance Redis pub/sub scaling (G1) |

---

## API Contract

| Method | Path | Auth | Behavior |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/health` | Public | Returns `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (ALWAYS `role: "fan"`, duplicate → `409`) |
| `POST` | `/api/auth/login` | Public | `{ email, password }` → `200 { token, user }` (wrong password → `401`) |
| `GET` | `/api/auth/me` | Bearer | Returns `{ user }` |
| `GET` | `/api/matches` | Public | List of matches including `id: "demo"` |
| `GET` | `/api/matches/:id` | Public | Match metadata, derived scoreboard & innings summaries |
| `GET` | `/api/matches/:id/scoreboard` | Public | Derived scoreboard only (cached by PWA service worker for offline mode) |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `{ balls: [...] }` with `seq > since`, ascending. Invalid match → `404` |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`"0-5" \| "6-10" \| "11+"`). Invalid → `400`, locked → `422`, duplicate → `409` |
| `GET` | `/api/matches/:id/predictions/me` | Bearer | Current user's predictions in active cycle |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked list `[{ rank, userId, name, points, predictions, exactHits }]` desc |
| `GET` | `/api/matches/:id/chat` | Public | Last 50 persisted chat messages (ascending) |
| `POST` | `/api/matches/:id/chat` | Bearer | `{ text }`. Rate limit 5 msgs / 10s (`429`). Abusive text → `422` (not stored/broadcast) |
| `POST` | `/api/matches/:id/ask` | Public | `{ question }` → `{ answer, refused }` strictly grounded in stored balls |
| `POST` | `/api/matches/:id/simulate` | Admin | Fan → `403`, unauth → `401`. Actions: `{ action: "step" \| "start" \| "pause" \| "speed", intervalMs?, count? }` |

### WebSocket Protocol (`/ws?matchId=<id>&since=<seq>`)
Message `type` values emitted by the server:
- `ball`: `{ type: "ball", seq, matchId, matchCycle, innings, over, ballInOver, legalBall, runs, batRuns, extraRuns, extraType, wicket, wicketType, batsman, nonStriker, bowler, battingTeam, bowlingTeam, commentary, totalRuns, totalWickets, oversCompleted, runRate, target, requiredRunRate, inningsEnded, matchEnded, winner, timestamp }`
- `commentary_update`: `{ type: "commentary_update", matchId, seq, commentary }` (optional async AI upgrade)
- `chat`: `{ type: "chat", id, matchId, userId, userName, text, createdAt }`
- `chat_history`: `{ type: "chat_history", matchId, messages }` (last 50 on join)
- `prediction_result`: `{ type: "prediction_result", matchId, matchCycle, innings, over, actualRuns, actualBucket, results }`
- `leaderboard`: `{ type: "leaderboard", matchId, leaderboard }`
- `innings_summary`: `{ type: "innings_summary", matchId, matchCycle, innings, battingTeam, totalRuns, totalWickets, oversCompleted, highlights }`
- `replay_complete`: `{ type: "replay_complete", matchId, replayedCount, lastSeq }`
- `pong` / protocol ping-pong heartbeat every `25s`

---

## Walkthrough Preparation (Key Architecture Decisions)

### 1. How does a reconnecting fan get missed balls with zero gaps or duplicates?
1. **Strictly increasing, never-reset `seq`:** Every ball is persisted inside a DB transaction that atomically executes `UPDATE "Match" SET "lastSeq" = "lastSeq" + 1`. `seq` never resets even when the demo match loops into a new cycle, and `@@unique([matchId, seq])` enforces uniqueness at the DB level.
2. **Persist before broadcast:** A ball is written and committed to PostgreSQL *before* `wsHub.broadcastBall()` runs.
3. **Replay-then-live buffering on the server:** When a client connects to `/ws?matchId=demo&since=42`:
   - It is **immediately** registered in `"replaying"` state with a dedicated in-memory queue (`buffer[]`) *before* any async DB query runs.
   - Any live ball bowled during the DB replay fetch is pushed to `buffer[]` instead of being sent out of order.
   - Server fetches `WHERE matchId = ? AND seq > 42 ORDER BY seq ASC`, sends every missed ball in order, and tracks `lastSentSeq`.
   - Server then drains `buffer[]`, discarding any ball with `seq <= lastSentSeq`, and flips the client to `"live"`.
4. **Client-side safety net:** `useMatchSocket` reconnects with exponential backoff, always passes its highest `lastSeq` as `since`, and deduplicates incoming frames with a `Set<number>`.

### 2. How do you stop AI from inventing stats?
1. **Compute facts in code first (`server/src/services/ask.ts`):** `computeMatchFacts()` calculates top scorer, leading wicket-taker, most sixes/fours, run rate, required rate, partnership, extras, and last wicket directly from stored `Ball` rows.
2. **Strict refusal path:** Out-of-scope / unanswerable / future-prediction questions (age, salary, weather, history, who will win, etc.) match refusal checks *before* any LLM call and return a deterministic refusal (`"I don't have that data for this match yet..."`).
3. **LLM only phrases verified facts:** The LLM receives a strict system prompt forbidding invented numbers and only rephrases our computed fact string. A post-check verifies every number in the verified fact survives intact in the LLM output; otherwise, the server falls back to the deterministic answer.
4. **Non-blocking commentary:** Every ball is broadcast immediately with deterministic template commentary (`buildTemplateCommentary`). Optional AI enhancement runs asynchronously *after* broadcast via `commentary_update`, so AI latency or outages never block the live feed.

### 3. What breaks first at 100,000 concurrent fans, and how would you scale?
1. **Single WebSocket node memory & file descriptors:** One Node process holding 100k open sockets exhausts RAM/FD limits and risks GC pauses during fan-out.
   - *Fix:* Run a fleet of stateless WS gateway instances behind an L4/L7 load balancer (e.g., 10–20 nodes × 5k–10k conns each) tuned with `ulimit -n`, connected via **Redis Pub/Sub** (or NATS/Kafka) so the simulator publishes once and every WS node fans out locally to its own sockets.
2. **Fan-out CPU / event-loop latency:** Serializing JSON 100,000 times per ball burns CPU.
   - *Fix:* Already pre-serialize JSON *once* per match broadcast (`wsHub.broadcast`). At 100k scale, use clustered WS workers + `uWebSockets.js` / binary or compressed fan-out.
3. **Database connection pool & read amplification on reconnect bursts:** If a blip drops 20k fans who all reconnect with `?since=X`, 20k simultaneous `Ball.findMany` queries will overwhelm Postgres.
   - *Fix:* Cache the last N balls in **Redis sorted set / stream** keyed by `seq` so 99% of reconnect replays hit Redis in <1ms; put **PgBouncer** in front of Postgres, add **read replicas** for scorecard/history queries, and enforce **jittered exponential backoff** on client reconnect (already implemented!).
4. **Chat moderation & LLM cost/rate limits:** 100k fans posting chat would blow through external AI API quotas and DB write IOPS.
   - *Fix:* Keep the local blocklist fast-path in front, batch/queue async AI moderation, use Redis-backed distributed rate limiting (`INCR` + `EXPIRE`), shard chat rooms or slow-mode viral matches, and offload static frontend assets to a **CDN**.

---

## Deploying to Render / Railway / Fly.io
1. Push this repository to GitHub (`github.com/Loop213/krikbuzz-live`).
2. Provision a free PostgreSQL database (Neon or Supabase) and copy `DATABASE_URL`.
3. Create a new **Docker** Web Service pointing at the repo's `Dockerfile`.
4. Set env vars: `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `NODE_ENV=production`, `SIMULATOR_INTERVAL_MS=2500`, and optionally `AI_PROVIDER` + `AI_API_KEY`.
5. Run `BASE_URL=https://your-service-url npm run test:live` to verify health, REST replay, and 50 simultaneous WebSocket clients against production.

---

## Bonus Features Included
- **PWA Offline Scorecard:** Installable web app manifest + service worker (`client/public/sw.js`) caching the app shell and last fetched scorecard (`GET /api/matches/demo/scoreboard`), backed by `localStorage`.
- **Voice Ask the Match:** Web Speech API microphone button in `AskMatch.tsx` (shown automatically on supporting browsers).
- **Innings Summary (G2):** Broadcasts grounded 3-highlight `innings_summary` banners whenever an innings ends.
# krikbuzzz
