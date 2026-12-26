# Krikbuzz Live — Architecture

This document describes the **actual implemented architecture** of Krikbuzz Live as it exists in the repository today. Where a capability is only a configuration hook and not wired in code (for example `REDIS_URL`), it is explicitly marked as such.

---

## 1. High-Level System Diagram

```text
                                ┌────────────────────────────────────────────┐
   Browser / Mobile             │              Vercel (Frontend)             │
   (React 19 + Vite 6 + TW v4)  │  • Serves built SPA (dist/client)          │
   • PWA Service Worker (sw.js) │  • vercel.json rewrites /api/* -> Render   │
   • localStorage offline cache │  • Note: /ws is NOT proxied by Vercel;     │
   • WS auto-reconnect +        │    production split deploys must set       │
     client gap-fill            │    VITE_WS_URL=wss://krikbuzzz.onrender.com│
            │                   └─────────────────────┬──────────────────────┘
            │  REST (/api/*) + WS (/ws)               │ HTTPS proxy (/api/*)
            ▼                                         ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   Render (Docker · Node 22 · Port 3001)                    │
│                                                                            │
│  ┌──────────────────────────────┐     ┌─────────────────────────────────┐  │
│  │ Express 5 REST API           │     │ Native `ws` WebSocket Hub       │  │
│  │ • /api/health                │     │ Path: /ws?matchId=<id>&since=   │  │
│  │ • /api/auth/* (JWT + bcrypt) │◄────┤ • Replay-then-live queue buffer │  │
│  │ • /api/matches/*             │     │ • 25s ping/pong heartbeat       │  │
│  │ • /api/history/* (Cricsheet) │     │ • 1 MB backpressure guard       │  │
│  │ • /api/admin/* (RBAC)        │     │ • Pre-serialized JSON fan-out   │  │
│  │ • Single-flight memory cache │     │ • Ephemeral typing & presence   │  │
│  │ • Also serves dist/client    │     └───────────────▲─────────────────┘  │
│  └──────────────┬───────────────┘                     │                    │
│                 │                          post-commit│broadcast           │
│  ┌──────────────▼───────────────┐     ┌───────────────┴─────────────────┐  │
│  │ Ball Simulator (per match)   │     │ Optional AI Layer (Gemini/Groq) │  │
│  │ • Sequential setTimeout loop │────►│ • Async commentary upgrade      │  │
│  │ • Skips overlapping ticks    │     │ • Grounded Ask the Match phrasing│ │
│  │ • Weighted T20 outcomes      │     │ • Chat moderation check         │  │
│  │ • Single-RT atomic PG CTE    │     │ • Instant deterministic/template│  │
│  │ • Bounded retry + P2028      │     │   fallback when no API key      │  │
│  │   uncertain-commit recovery  │     └─────────────────────────────────┘  │
│  └──────────────┬───────────────┘                                          │
│                 │                                                          │
│  ┌──────────────▼───────────────┐     ┌─────────────────────────────────┐  │
│  │ Announcement Scheduler       │     │ REDIS_URL (hook present,        │  │
│  │ (in-process interval)        │     │ NOT wired — single instance)    │  │
│  └──────────────────────────────┘     └─────────────────────────────────┘  │
└─────────────────┬──────────────────────────────────────────────────────────┘
                  │ Prisma ORM 6.6.0 (single reused PrismaClient)
                  ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   Neon PostgreSQL (PgBouncer pooled URL)                   │
│       (Local dev/test alternative: prisma/schema.sqlite.prisma)            │
└────────────────────────────────────────────────────────────────────────────┘
```

### Deployment Topology
- **Split deployment (live):** Frontend on **Vercel** (`https://krikbuzzz.vercel.app/`), Backend + WebSocket on **Render** (`https://krikbuzzz.onrender.com`).
- **Single-origin capability:** The Express server also serves `dist/client`, so opening `https://krikbuzzz.onrender.com` directly serves frontend, REST API, and WebSocket from one origin.

---

## 2. Data Model (`prisma/schema.prisma`)

PostgreSQL is the production database (`prisma/schema.prisma`). A mirrored SQLite schema (`prisma/schema.sqlite.prisma`) exists solely for zero-setup automated tests. Every model actually present in `prisma/schema.prisma` is listed below.

### Core Live Match & Auth Models

| Model | Key Fields | Relations | Unique Constraints & Indexes |
| :--- | :--- | :--- | :--- |
| `User` | `id` (cuid PK), `email`, `name`, `passwordHash`, `role` (`"fan"` default; `moderator` / `admin` / `super_admin`), `isBanned`, `banReason`, `tokenVersion`, `lastLoginAt`, `lastLoginIp`, `createdAt` | Has many `Prediction`, `ChatMessage`, `UserSession`, `SuspiciousFlag` | `@unique(email)` |
| `UserSession` | `id` (PK), `userId` (FK), `ipAddress`, `userAgent`, `issuedAt`, `expiresAt`, `revoked` | Belongs to `User` (`onDelete: Cascade`) | `@@index([userId, revoked])` |
| `SuspiciousFlag` | `id` (PK), `userId` (FK), `reason`, `severity`, `cleared`, `createdAt` | Belongs to `User` (`onDelete: Cascade`) | `@@index([userId, cleared])` |
| `Match` | `id` (PK, e.g. `"demo"`), `title`, `teamA`/`teamB`, shorts, colors, `teamAPlayers`/`teamBPlayers` (JSON), `pendingTeamConfig`, `oversLimit` (20), `status`, `isArchived`, `scenario`, `probabilitiesJson`, `intervalMs` (2500), `currentCycle`, `currentInnings`, `lastSeq` (never resets), `target`, `winner`, `createdAt`, `updatedAt` | Has many `Ball`, `Prediction`, `ChatMessage`, `InningsSummary` | PK `id` |
| `Ball` | `id` (autoincrement PK), `matchId` (FK), `seq`, `matchCycle`, `innings`, `over`, `ballInOver`, `legalBall`, `runs`, `batRuns`, `extraRuns`, `extraType`, `wicket`, `wicketType`, `batsman`, `nonStriker`, `bowler`, `battingTeam`, `bowlingTeam`, `commentary`, `commentarySource`, `aiLatencyMs`, `totalRuns`, `totalWickets`, `oversCompleted`, `runRate`, `target`, `requiredRunRate`, `inningsEnded`, `matchEnded`, `winner`, `timestamp` | Belongs to `Match` (`onDelete: Cascade`) | `@@unique([matchId, seq])`, `@@index([matchId, matchCycle, seq])`, `@@index([matchId, matchCycle, innings, over])`, `@@index([timestamp])` |
| `Prediction` | `id` (PK), `matchId` (FK), `userId` (FK), `matchCycle`, `innings`, `over`, `bucket` (`"0-5"` / `"6-10"` / `"11+"`), `status` (`"pending"` / `"scored"`), `actualRuns`, `pointsAwarded`, `ipAddress`, `isArchived`, `snapshotId`, `createdAt`, `scoredAt` | Belongs to `Match`, `User` (`onDelete: Cascade`) | `@@unique([matchId, userId, matchCycle, innings, over])`, `@@index([matchId, matchCycle, innings, over, status])`, `@@index([matchId, userId])`, `@@index([createdAt])` |
| `ChatMessage` | `id` (PK), `matchId` (FK), `matchCycle` (nullable `match_cycle`), `userId` (FK), `userName`, `text`, `replyToId` (`reply_to_id`), `isSystem` (`is_system`), `badge`, `isPinned`, `isArchived`, `moderationStatus`, `moderationReason`, `createdAt` | Belongs to `Match`, `User` (`onDelete: Cascade`); has many `ChatReaction` | `@@index([matchId, createdAt])`, `@@index([matchId, matchCycle, createdAt])`, `@@index([matchId, moderationStatus, isArchived, createdAt])` |
| `InningsSummary` | `id` (PK), `matchId` (FK), `matchCycle`, `innings`, `battingTeam`, `totalRuns`, `totalWickets`, `oversCompleted`, `highlights` (JSON array), `createdAt` | Belongs to `Match` (`onDelete: Cascade`) | `@@unique([matchId, matchCycle, innings])` |

### Chat Pro, Polls & Ask Models

| Model | Table (`@@map`) | Key Fields | Constraints & Indexes |
| :--- | :--- | :--- | :--- |
| `ChatReaction` | `chat_reactions` | `id`, `messageId` (FK -> `ChatMessage`), `userId`, `emoji`, `createdAt` | `@@unique([messageId, userId, emoji])`, `@@index([messageId])` |
| `ChatReport` | `chat_reports` | `id`, `messageId`, `matchId`, `reporterId`, `reason`, `status`, `createdAt` | `@@index([matchId, status])` |
| `Poll` | `polls` | `id`, `matchId`, `question`, `optionsJson`, `createdById`, `createdByName`, `isSystem`, `closesAt`, `status`, `createdAt` | Has many `PollVote`; `@@index([matchId, status])` |
| `PollVote` | `poll_votes` | `id`, `pollId` (FK -> `Poll`), `userId`, `optionIndex`, `createdAt` | `@@unique([pollId, userId])` (one vote per user; re-vote updates via upsert) |
| `AskHistory` | `ask_history` | `id`, `matchId`, `userId`, `question`, `answer`, `scope`, `language`, `createdAt` | `@@index([userId, matchId, createdAt])` |
| `AskFeedback` | `ask_feedback` | `id`, `matchId`, `userId` (nullable), `question`, `answer`, `rating`, `reason`, `createdAt` | `@@index([createdAt])` |

### Admin, Operations, Moderation & AI Control Models

| Model | Key Fields | Constraints & Indexes |
| :--- | :--- | :--- |
| `AuditLog` | `id`, `adminId`, `adminEmail`, `adminRole`, `action`, `target`, `oldValue`, `newValue`, `createdAt` | `@@index([createdAt])`, `@@index([action])` |
| `AppSetting` | `key` (PK), `value` (JSON string), `updatedAt` | PK `key` |
| `Announcement` | `id`, `title`, `message`, `type`, `expiryMinutes`, `expiresAt`, `scheduledFor`, `sentAt`, `status`, `clientCount`, `createdById`, `createdByEmail`, `createdAt` | `@@index([status, expiresAt])`, `@@index([createdAt])` |
| `TeamConfig` | `id`, `name`, `shortName`, `color`, `playersJson`, `isDefault`, `createdAt`, `updatedAt` | `@unique(name)` |
| `ModerationQueueItem` | `id`, `matchId`, `userId`, `userName`, `text`, `reason`, `source`, `status`, `reviewedBy`, `reviewedAt`, `createdAt` | `@@index([status, createdAt])` |
| `LeaderboardSnapshot` | `id`, `matchId`, `name`, `fromCycle`, `entriesJson`, `createdByEmail`, `createdAt` | `@@index([matchId, createdAt])` |
| `PromptVersion` | `id`, `kind`, `version`, `prompt`, `createdByEmail`, `createdAt` | `@@unique([kind, version])` |
| `AiQualityLog` | `id`, `kind`, `inputSummary`, `outputText`, `rating`, `source`, `latencyMs`, `ratedByEmail`, `createdAt` | `@@index([createdAt])` |
| `AskLog` | `id`, `matchId`, `question`, `answer`, `refused`, `source`, `latencyMs`, `createdAt` | `@@index([createdAt])` |
| `ErrorLog` | `id`, `route`, `method`, `statusCode`, `message`, `createdAt` | `@@index([createdAt])` |
| `AdminAlert` | `id`, `kind`, `severity`, `title`, `message`, `isRead`, `createdAt` | `@@index([isRead, createdAt])` |

### Historical Match Archive Models (Cricsheet, Read-Only)

| Model | Table (`@@map`) | Key Fields | Constraints & Indexes |
| :--- | :--- | :--- | :--- |
| `HistoricalMatch` | `historical_matches` | `id`, `sourceId`, `date`, `venue`, `city`, `team1`, `team2`, `tossWinner`, `tossDecision`, `matchType`, `competition`, `winner`, `resultText`, `playerOfMatch`, `createdAt` | `@unique(sourceId)`, `@@index([date])`, `@@index([competition])`, `@@index([team1])`, `@@index([team2])` |
| `HistoricalInnings` | `historical_innings` | `id`, `matchId` (FK), `inningsNumber`, `team`, `totalRuns`, `totalWickets`, `totalOvers` | `@@unique([matchId, inningsNumber])`, `@@index([matchId])` |
| `HistoricalBall` | `historical_balls` | `id` (autoincrement), `matchId` (FK), `inningsNumber`, `over`, `ball`, `batter`, `bowler`, `nonStriker`, `runsBatter`, `runsExtras`, `runsTotal`, `extraType`, `wicketKind`, `playerOut`, `fielders`, `cumulativeRuns`, `cumulativeWickets` | `@@index([matchId, inningsNumber, over, ball])`, `@@index([batter])`, `@@index([bowler])` |
| `HistoricalImportLog` | `historical_import_logs` | `id`, `competitions`, `fromDate`, `maxMatches`, `matchesFound`, `matchesImported`, `matchesSkipped`, `ballsImported`, `errorsCount`, `status`, `triggeredBy`, `notes`, `createdAt` | `@@index([createdAt])` |

---

## 3. Realtime Flow

### A. Ball Creation, Atomic Persistence & Fan-Out
1. **Sequential scheduler (`server/src/services/simulator.ts`):** Uses a per-match `setTimeout` chain (not `setInterval`). If a previous delivery is still in flight, the scheduled tick is skipped (`skippedTicks++`) rather than accumulating concurrent DB transactions.
2. **State calculation outside transaction:** Reads `Match` and minimal `Ball` columns for `currentCycle`, computes next outcome, runs, legal-ball overs, run rate, required run rate, innings/match completion, and deterministic template commentary in pure TypeScript (`server/src/services/scorecard.ts`).
   - `computeInningsState()` tracks a `dismissedSet` and `pickNextBatter()` so `totalWickets === batsmen.filter(b => b.isOut).length` holds even if legacy race rows exist.
3. **Single-round-trip atomic commit:**
   - **PostgreSQL (production):** Executes a single atomic CTE via `prisma.$queryRaw`:
     `WITH updated_match AS (UPDATE "Match" SET "lastSeq" = "lastSeq" + 1, ... WHERE "id" = $1 AND "lastSeq" = $expectedLastSeq RETURNING "lastSeq") INSERT INTO "Ball" (...) SELECT ..., updated_match."lastSeq", ... FROM updated_match RETURNING *`.
   - **SQLite (tests):** Falls back to a short `prisma.$transaction` with optimistic `updateMany` guard and configurable `PRISMA_TX_TIMEOUT_MS` / `PRISMA_TX_MAX_WAIT_MS`.
   - **Uncertain commit recovery:** On `P2028` / `P1017` / `P1008`, checks whether `Ball(matchId, expectedLastSeq + 1)` already committed before retrying (bounded exponential backoff + jitter).
4. **Post-commit invalidation & fan-out:**
   - Immediately calls `invalidateMatchCache(matchId)` (`server/src/services/cache.ts`).
   - Calls `wsHub.broadcastBall(matchId, savedBall)` **only after** DB commit, guarding against duplicate broadcasts with `lastBroadcastSeq`.
   - `wsHub` pre-serializes JSON **once per match**, skips stalled slow consumers (`bufferedAmount > 1 MB`), and emits `ws_ball_fanout` logs if fan-out exceeds `50ms` or drops a slow client.
5. **Non-blocking post-commit side effects:** System chat messages (stamped with `matchCycle`), idempotent batched prediction scoring (`scoreCompletedOver`), innings summary highlights, and optional async Gemini/Groq commentary enhancement (`commentary_update`) all execute *after* the ball broadcast.

### B. Reconnect Replay (`since=<seq>`)
1. Client connects to `/ws?matchId=<id>&since=<lastSeq>`.
2. Server immediately places the socket into `"replaying"` state with an in-memory `buffer[]` *before* awaiting any DB query.
3. Any live ball broadcast while replay is running gets appended to `buffer[]` instead of interleaving out of order.
4. Server queries `Ball WHERE matchId = ? AND seq > since ORDER BY seq ASC`, sends every missed delivery in order, updating `client.lastSentSeq`.
5. Server sends cached current-cycle `chat_history`, pinned message, active announcements, maintenance state, slow mode, feature flags, and real `onlineCount` presence.
6. Server drains `buffer[]`, discarding any frame with `seq <= client.lastSentSeq`, switches client to `"live"`, and sends `replay_complete`.
7. Protocol ping/pong heartbeat runs every `25s` and terminates unresponsive sockets.

### C. Client Gap-Fill & Backoff (`client/src/hooks/useMatchSocket.ts` & `client/src/App.tsx`)
- On initial load, the frontend hydrates recent balls (`lastSeq - 40`) via REST and opens WebSocket near the live edge (`hydratedMax - 1`) while displaying cached `localStorage` scoreboard data immediately.
- If a live WS ball arrives with `seq > lastSeq + 1`, `App.tsx` immediately calls `GET /api/matches/:id/balls?since=<lastSeq>` and merges missed balls sorted by `seq` so commentary and "This Over" never skip deliveries.
- Reconnect uses jittered exponential backoff (`350ms` → max `5s`).
- If WS is not live, a slow `15s` fallback poll keeps the page updated without hammering the backend.
- Full `/scoreboard` REST refreshes are throttled to at most once every `10s` (or immediately on wicket, over end, innings end, or match end).

---

## 4. Key Trade-Offs

| Decision | Trade-Off Made | Why / Consequence |
| :--- | :--- | :--- |
| **Single backend instance vs Redis pub/sub** | `REDIS_URL` env hook is **present in `config/env.ts`, NOT wired** to a Redis client or adapter. | Keeps free-tier deployment simple with zero extra service. Trade-off: horizontal scaling across 2+ WS nodes requires wiring Redis pub/sub (or NATS/Kafka) first. |
| **PostgreSQL (prod) vs SQLite (dev/test)** | Dual schemas (`schema.prisma` + `schema.sqlite.prisma`). | PostgreSQL handles Neon serverless pooling and atomic CTE writes in prod; SQLite enables fast, zero-setup isolated `vitest` runs (11 files, 62 tests). Trade-off: schema changes must be applied to both files. |
| **Native `ws` vs Socket.IO** | Chose native `ws` attached to the same HTTP server. | Smaller overhead, exact query-param URL contract (`/ws?matchId=&since=`), simple backpressure handling and replay buffering. Trade-off: manual reconnect/backoff and room management in `wsHub.ts`. |
| **Template fallback vs LLM latency** | Broadcasts deterministic template commentary immediately; optional LLM runs async afterwards. | Zero delay on live ball fan-out and app works 100% with no API key. Trade-off: without `AI_API_KEY`, commentary uses curated templates instead of LLM phrasing. |
| **Short in-memory single-flight cache** | `apiCache` caches hot endpoints for `1.5s–2s` per Node process and invalidates on writes. | Coalesces 100 concurrent cold reads into 1 DB query on free tier. Trade-off: cache is process-local (fine for single instance; would need Redis if multi-instance). |
| **Split deployment (Vercel + Render) vs single origin** | Live site hosts frontend on Vercel and backend on Render. | Fast global static CDN on Vercel, Docker backend on Render. Trade-off: Vercel does **not** proxy WebSockets, so `VITE_WS_URL=wss://krikbuzzz.onrender.com` must be set on Vercel, and Render CORS must allow the Vercel origin. Serving directly from Render works as a true single origin. |
| **Cross-region Render ↔ Neon** | Render (`Oregon`) and Neon (`ap-southeast-1 Singapore`) are currently in different regions. | Keeps existing free resources untouched. Trade-off: ~160–220 ms network RTT per uncached DB query; co-locating both in the same region cuts latency substantially. |
| **What breaks first at 100,000 concurrent fans?** | 1) Single Node WS process RAM/file descriptors & GC pauses during fan-out. 2) Reconnect replay bursts hitting Postgres directly (especially large `since=0` replays). 3) DB write contention on chat/predictions and external LLM quota/cost. | Mitigations: fleet of stateless WS gateways behind L4/L7 LB + Redis pub/sub, Redis stream/sorted-set cache for recent balls, read replicas + PgBouncer, distributed rate limits, slow-mode/sharded chat rooms, and CDN offload. |
