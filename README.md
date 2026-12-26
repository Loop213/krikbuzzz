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
| `AI_TIMEOUT_MS` | No | LLM request timeout in ms (default: `3000`, clamped `500..15000`) |
| `PORT` | No | HTTP + WS server port (default: `3001`) |
| `CORS_ORIGIN` | No | Comma-separated allowed origins (default: `*`) |
| `SIMULATOR_INTERVAL_MS` | No | Ball interval in ms (default: `2500`, min `250`) |
| `SIMULATOR_AUTO_START` | No | `true` / `false` (default: `true`) |
| `SIMULATOR_LOG_PERF` | No | Structured JSON simulator perf logs (`true` / `false`) |
| `PRISMA_TX_TIMEOUT_MS` | No | Interactive tx fallback timeout in ms (default: `60000`) |
| `PRISMA_TX_MAX_WAIT_MS` | No | Tx pool wait timeout in ms (default: `10000`) |
| `PRISMA_MAX_RETRIES` | No | Bounded transient DB retries (default: `3`) |
| `REDIS_URL` | No | Config hook only — **not wired** to Redis pub/sub yet |
| `VITE_API_URL` | No | Frontend API base URL for split deployments (leave empty for same-origin/Vercel proxy) |
| `VITE_WS_URL` | No | Frontend WS origin for split deployments (e.g. `wss://krikbuzzz.onrender.com`) |

---

## Test Logins (Demo / Evaluation Only)

These are throwaway demo accounts strictly for evaluating the live app (`https://krikbuzzz.vercel.app/` / `https://krikbuzzz.onrender.com`):

| Role | Email | Password | Verified Live |
| :--- | :--- | :--- | :---: |
| **Fan (evaluation)** | `eval.fan@krikbuzz.live` | `EvalFanPass2026!` | Yes (`POST /api/auth/login` → `200`, `role: "fan"`) |
| **Fan (seeded demo)** | `fan@krikbuzz.live` | `DemoFan123!` | Yes (`POST /api/auth/login` → `200`, `role: "fan"`) |
| **Admin (`super_admin`)** | `admin@krikbuzz.live` | Set via `ADMIN_PASSWORD` env var *(not committed to this public repo for security)* | Yes (`POST /api/auth/login` → `200`, `role: "super_admin"`) |

> **Local / fresh evaluation admin setup:** Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`, then run `npm run db:seed`. The seed script creates or syncs the `super_admin` account idempotently. Public signup (`POST /api/auth/signup`) always creates role `fan`.

---

## Feature Status

Status below reflects what is actually implemented and verified in code / on the live deployment as of `2026-12-26`:

| Feature | Status | Notes |
| :--- | :---: | :--- |
| Auth & roles | **Working** | JWT + bcrypt, duplicate `409`, wrong password `401`, fan→admin `403`, public signup always `fan`. |
| Live scoreboard | **Working** | Derived from stored balls; `totalWickets` matches dismissed batters (`dismissedSet` guard). |
| Ball-by-ball feed | **Working** | Atomic `pg_cte` seq persistence, latest-first UI, client gap-fill via `/balls?since=`. |
| WebSocket fan-out | **Working** | Native `ws`, pre-serialized JSON, 1 MB backpressure guard, 25s heartbeat, 50-client test `<1s`. Split Vercel deploys require `VITE_WS_URL=wss://krikbuzzz.onrender.com`. |
| Reconnect replay | **Working** | Server buffers live balls during DB replay of `since=<seq>`, client deduplicates by `seq`. |
| Predictions & locking | **Working** | `0-5`/`6-10`/`11+`, 1 per user/over (`409`), lock at over start (`422`), idempotent batched scoring (`10`/`3`/`0`). |
| Leaderboard | **Working** | Real scored predictions only; live WS updates; `scripts/seed-demo-predictions.mjs` available to populate via real API calls. |
| Fan chat | **Working** | Cycle-isolated chat, replies, `@mentions`, reactions + floating bursts, polls (1 vote upsert), slow mode, local block, report. |
| Chat rate limit | **Working** | 5 messages / 10s per user → `429` with `Retry-After`. |
| AI moderation | **Working** | LLM check + local blocklist fallback, abusive → `422` (not stored/broadcast), Hinglish fan banter verified safe. |
| AI commentary | **Working** | Non-blocking async enhancement after broadcast; instant template fallback when `AI_API_KEY` is unset. |
| Ask the Match | **Working** | Grounded stats computed in code, LLM only phrases, refusal path, English/Hinglish/Hindi, Answer Cards, history, feedback, `20/min` limit, fixed pluralisation. |
| Voice Ask | **Working** | Web Speech API mic input + `speechSynthesis` read-aloud with unsupported-browser fallback. |
| PWA offline scorecard | **Working** | Installable manifest + `sw.js` (`v6`) caching app shell & last scorecard with `localStorage` fallback. |
| Push notifications | **Not implemented** | No Web Push / `Notification` permission flow or server push sender in this repo. |
| AI innings summary | **Working** | Deterministic 3-highlight summary persisted and broadcast as `innings_summary` when an innings ends. |
| Admin panel | **Working** | RBAC (`super_admin`/`admin`/`moderator`), analytics, announcements, maintenance, teams, matches, scenarios, moderation queue/reports, polls history, AI prompt editor, backups, audit logs. |
| Match archive (Cricsheet) | **Working** | Read-only `/api/history/*` APIs, importer script (`scripts/import-cricsheet.mjs`), attribution & license preserved (`data/cricsheet/LICENSE.txt`). |
| Redis scaling | **Not implemented** | `REDIS_URL` env hook is parsed in `server/src/config/env.ts`, not wired to any Redis client or pub/sub adapter. |

---

## AI Usage Log

### Development-Time AI Assistance
- **Coding assistant (Antigravity):** Used for iterative full-stack scaffolding, refactoring (`P2028` simulator fix, single-flight cache, WS backpressure, scorecard `dismissedSet` guard, cycle-isolated chat, floating reaction CSS animations), automated test authoring, debugging, and documentation drafting (`README.md`, `ARCHITECTURE.md`). All generated code was verified via `typecheck`, production builds, `vitest` test runs (11 files, 62 tests), and live endpoint checks.
- *(Developer note: if you used additional external AI tools during ideation or UI design, add them here accurately.)*

### Runtime AI Integration
- **Provider:** Optional **Gemini** (default) or **Groq** configured via `AI_PROVIDER`, `AI_API_KEY`, and `AI_MODEL` (timeout bounded via `AI_TIMEOUT_MS`, rate-capped per minute in admin AI settings).
- **Where used at runtime:**
  1. **Ball commentary (`server/src/services/ai.ts`):** Runs asynchronously *after* the ball is committed and broadcast via WebSocket (`commentary_update`). Falls back immediately to deterministic template commentary (`server/src/services/commentary.ts`).
  2. **Ask the Match (`server/src/services/ask.ts`):** Computes all facts strictly from stored `Ball` rows in code first, then optionally asks the LLM only to phrase the verified fact.
  3. **Chat moderation (`server/src/services/moderation.ts`):** Runs local blocklist/spam rules first, then optional fast LLM moderation with timeout fallback to local rules.
- **Zero-key guarantee:** When `AI_API_KEY` is unset or times out, the entire app runs deterministically with template commentary, fact-only answers, and local moderation — never blocking or crashing.
- **Grounding & refusal:** Out-of-scope / unanswerable / future-prediction questions hit deterministic refusal checks before any LLM call and return `"I don't have that data for this match yet..."`. Numbers are always derived in TypeScript from stored database rows, never from LLM memory.

---

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full system diagram, complete Prisma data model, realtime flow, and engineering trade-offs.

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

## Advanced Admin API (`/api/admin/*`)

All `/api/admin/*` endpoints require a valid Bearer JWT (`401` if missing, `403` for fans). Granular roles: `super_admin`, `admin`, and `moderator` (moderators can only access announcements, moderation, chat pin/slow-mode, alerts, and global search). Every mutation is audit-logged in `AuditLog`.

| Area | Endpoints |
| :--- | :--- |
| **Analytics & Audit** | `GET /api/admin/analytics?range=today\|7d\|30d\|custom`, `GET /api/admin/analytics/export`, `GET /api/admin/audit` |
| **Broadcast & Maintenance** | `GET/POST /api/admin/announcements`, `DELETE /api/admin/announcements/:id`, `GET/PATCH /api/admin/maintenance` |
| **Teams & Players** | `GET/POST /api/admin/teams`, `PATCH/DELETE /api/admin/teams/:id`, `POST /api/admin/teams/reset`, `GET /api/admin/teams/export`, `POST /api/admin/teams/import` |
| **Matches & Simulator** | `GET/POST /api/admin/matches`, `POST /api/admin/matches/:id/start\|pause\|archive`, `GET /api/admin/simulator/presets`, `POST /api/admin/simulator/scenario`, `PATCH /api/admin/simulator/probabilities`, `POST /api/admin/load-test` |
| **Users, Sessions & Flags** | `GET /api/admin/users`, `GET/PATCH /api/admin/users/:id`, `POST /api/admin/users/:id/force-logout`, `POST /api/admin/users/bulk`, `GET /api/admin/flags`, `PATCH /api/admin/flags/:id/clear` |
| **Moderation Pro** | `GET/PATCH /api/admin/moderation/settings`, `POST /api/admin/moderation/test`, `GET /api/admin/moderation/queue`, `POST /api/admin/moderation/queue/:id/approve\|reject`, `PATCH /api/admin/chat/slow-mode`, `POST /api/admin/chat/pin`, `GET/DELETE /api/admin/chat/messages` |
| **Predictions Pro** | `GET/PATCH /api/admin/predictions/settings`, `GET /api/admin/predictions/fraud`, `GET /api/admin/predictions/export`, `POST /api/admin/leaderboard/archive`, `GET /api/admin/leaderboard/snapshots` |
| **AI Control Centre** | `GET/PATCH /api/admin/ai/settings`, `GET/PATCH /api/admin/ai/prompts`, `POST /api/admin/ai/prompts/rollback`, `POST /api/admin/ai/preview`, `GET/POST /api/admin/ai/quality` |
| **System, Backup & Search** | `GET /api/admin/system`, `GET /api/admin/backup`, `POST /api/admin/restore`, `GET/PATCH /api/admin/retention`, `GET/DELETE /api/admin/errors`, `GET/PATCH /api/admin/feature-flags`, `GET /api/admin/alerts`, `PATCH /api/admin/alerts/:id/read`, `GET /api/admin/search?q=` |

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

---

## Historical Match Data (Cricsheet)

**Attribution:** `Historical data: Cricsheet.org (ODC-BY)` — license preserved at [data/cricsheet/LICENSE.txt](data/cricsheet/LICENSE.txt).

### Official Download URLs Used
- **IPL (JSON):** `https://cricsheet.org/downloads/ipl_json.zip` (~5.2 MB)
- **Men's T20 Internationals (JSON):** `https://cricsheet.org/downloads/t20s_male_json.zip` (~14.8 MB)

*(Optional future expansion URLs supported in `scripts/import-cricsheet.mjs`: `odis_male_json.zip`, `tests_male_json.zip`. You can also add BBL/PSL/etc. from https://cricsheet.org/downloads/.)*

### Environment Variables
```env
CRICSHEET_COMPETITIONS="ipl,t20i"
CRICSHEET_FROM_DATE="2025-12-23"
CRICSHEET_MAX_MATCHES=500
```

### Running the Importer
```bash
npm run import:cricsheet
# Force re-download archives:
node scripts/import-cricsheet.mjs --force
```
- Downloads official zips into `data/cricsheet/raw/` (gitignored). If download is blocked, place the zip manually at `data/cricsheet/raw/ipl_json.zip` or `t20s_male_json.zip`.
- Idempotent (skips already-imported `source_id`s), safe zip extraction (rejects path traversal), logs progress every 50 matches, skips corrupt files without crashing.
- **Storage estimate (default slice):** ~500 T20 matches ≈ ~115,000 balls ≈ **25–40 MB** in PostgreSQL (including indexes).
- **Important scope note:** Player & team stats from `/api/history/*` reflect **only the imported Cricsheet slice**, never full career totals.

### Historical APIs (Read-Only)
- `GET /api/history/meta`
- `GET /api/history/matches?competition=&team=&from=&to=&search=&page=&limit=`
- `GET /api/history/matches/:id`
- `GET /api/history/matches/:id/balls?innings=&page=&limit=`
- `GET /api/history/matches/:id/scorecard`
- `GET /api/history/players/search?q=`
- `GET /api/history/players/:name/stats`
- `GET /api/history/teams/:team/stats`
- Admin-only: `POST /api/admin/history/import`, `GET /api/admin/history/status`

---

## Ask the Match Pro & Live Fan Chat Pro

### Ask the Match Enhancements
- **Backward-compatible contract:** `POST /api/matches/:id/ask` accepts `{ question, language? }` (`english` | `hinglish` | `hindi`) and always returns `{ answer, refused, card?, followUps?, scope?, language }`.
- **Grounded question types:** top/second scorer, most fours/sixes, best/most economical bowler, current partnership, last 5 overs, last 10 balls, balls since last boundary/wicket, RRR/runs needed/balls remaining/wickets in hand/projected score (labeled as projection), batsman vs bowler head-to-head, over-by-over summary, biggest over, player comparisons, and scoped Cricsheet historical lookups.
- **New endpoints:**
  - `GET /api/matches/:id/ask/suggestions` — situation-aware question chips
  - `GET /api/matches/:id/ask/history` (auth) — per-user saved Q&A history
  - `DELETE /api/matches/:id/ask/history` (auth) — clear user's history
  - `POST /api/matches/:id/ask/feedback` — thumbs up/down with optional reason (`wrong number` / `unclear` / `other`)
- **Rate limit:** 20 questions / minute per user or IP (`429 ASK_RATE_LIMITED`).
- **UI features:** Answer Cards with mini horizontal bars, copy/share, follow-up chips, "Surprise me", scope label (`Live demo match · seq up to #N` or Cricsheet scope), Web Speech API voice input, and `speechSynthesis` read-aloud toggle.

### Live Fan Chat Enhancements
- **Backward-compatible contract:** `POST /api/matches/:id/chat` still enforces **5 messages / 10s → `429`** and **moderation → `422`** (not stored, not broadcast). Optional `replyToId` supported.
- **New endpoints:**
  - `GET /api/matches/:id/chat?before=<id>&limit=` — upward pagination (`hasMore`, `pinned`, `slowModeSeconds`, `onlineCount`)
  - `POST /api/matches/:id/chat/:messageId/react` (auth) — toggle reaction (`❤️ 🔥 👏 😮`), one per user per message per emoji
  - `POST /api/matches/:id/chat/:messageId/report` (auth) — report message to admin queue
  - `GET /api/matches/:id/polls/active` — recent/active chat polls
  - `POST /api/matches/:id/polls` (auth) — moderated poll creation (1 poll / 5 min for fans)
  - `POST /api/matches/:id/polls/:pollId/vote` (auth) — **one vote per user** (re-voting updates the existing vote via DB upsert so total votes never inflate)
  - Admin-only: `GET /api/admin/chat/reports`, `PATCH /api/admin/chat/reports/:id`
- **New WebSocket message types (existing `ball` & `chat` unchanged):** `chat_reaction`, `chat_delete`, `typing` (ephemeral, throttled, 3s expiry, never stored in DB), `presence` (`onlineCount`), `moment_reaction` (throttled match moment bursts), `poll`, `poll_result`, `system` (wickets, 50/100 milestones, innings break, match result, prediction over settled — non-rate-limited).
- **Safety & local blocking:** All messages, mentions, and URLs render strictly as React nodes (never `dangerouslySetInnerHTML`) to prevent XSS. User blocking is **local-only** (`localStorage` key `krikbuzz_blocked_users_v1`) so blocked users are hidden only for the blocker.
