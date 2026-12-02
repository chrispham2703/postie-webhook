# One database client per process, and a clean stop on deploy — Design

> **Status:** Accepted (2026-12-01)
> **Related:** [WORKER_RECONNECT.md](./WORKER_RECONNECT.md), [DEPLOY.md](../DEPLOY.md), `src/workers/*`, `src/app.js`

---

## 1. Problem

Two production gaps from the "production this week" list (items 6 and 7).

**Item 6: 13 database clients.** 13 files each run `new PrismaClient()` (stores, services,
middleware, `health.js`, the 3 workers). Each client has its own connection pool, sized by
Prisma's default (`cpus * 2 + 1`). The API alone loads 10 of them, so under a burst it can open
many times the connections it needs. Postgres has a fixed connection limit, shared by all 4
services. Once it's full, new queries fail and customers get `500` on `POST /api/events`.

**Item 7: no SIGTERM handling.** No process listens for `SIGTERM`, which is what Railway sends
before stopping the old version on every deploy. Today, on each deploy:

| Process | What happens to the work in hand | What the customer sees |
|---|---|---|
| API | Requests in progress are cut off | `POST /api/events` gets a connection reset. If the event was saved but not published, it arrives 5–8 min late (via `recoveryScan`) |
| Worker | A send in progress is cut off before its result is saved | The claim hold runs out and `retryPoller` sends it again: ~1–1.5 min late, and **twice** if the first send had reached them |
| Pollers | A tick in progress is cut off | Nothing lost (the next tick redoes it) |
| All | DB connections aren't closed, Postgres drops them later | Fewer free connections right after each deploy (makes item 6 worse) |

The worker already knows how to drain (`shutdown()` in `deliveryWorker.js`, from
WORKER_RECONNECT). It just never runs on `SIGTERM`.

**Done means** (what a customer receiving webhooks sees):

1. If we deploy while webhooks are flowing, no one receives a webhook twice because of the
   deploy, and none arrives more than a few seconds late because of it.
2. A `POST /api/events` that is in progress when we deploy gets its normal `202`, not a
   connection error.
3. A burst of events doesn't turn into `500`s from running out of database connections. Checkable:
   with the API running, `pg_stat_activity` shows connections from **one** pool, not several.

---

## 2. Options considered

### Item 6 (database client)

**6-A: One shared client in `src/db.js`.** Every file does `const prisma = require('../db')`.
One pool per process, one place to `$disconnect()` on shutdown. Mechanical change, 13 files.

**6-B: Keep 13 clients, cap each with `?connection_limit=2` in `DATABASE_URL`.** No code
change. But it's still 13 pools (just smaller), shutdown still has 13 clients to close, and the
cap is hidden in an environment variable.

### Item 7 (shutdown)

**7-A: Handle SIGTERM inline in each of the 4 entry files.** Each file writes its own
"stop taking work → wait → close → exit". Clear to read, but 4 copies of the same timeout logic.

**7-B: One small helper, `src/utils/shutdown.js`, used by all 4.**
`onShutdown(name, cleanup)` listens for `SIGTERM`/`SIGINT` once, runs that process's `cleanup`
with a time cap (10s), then exits. Each process only writes what's specific to it:
- API: `server.close()` (stop accepting, finish open requests) → close RabbitMQ → `$disconnect()`
- Worker: reuse its existing `shutdown()` (finish in-flight sends, capped) → `$disconnect()`
- Pollers: `clearInterval` → wait for the current tick → close RabbitMQ → `$disconnect()`

**7-C: No code; rely on the safety nets.** The claim hold, `retryPoller`, and `recoveryScan`
already make sure nothing is *lost*. But every deploy keeps causing the late and duplicate
webhooks in the table above, so Done means 1 and 2 fail.

---

## 3. Chosen approach

**Christopher:** I chose 6A and 7B, with worker prefetch 10 and a 10s cap. One shared pool is
easier to control than many: each process now has exactly one, so 4 in total instead of up to 10 in
the API alone. The cost is touching 13 files at once, where one is easy to miss (`tests/db.test.js`
catches that). I chose 7B because one shutdown rule shared by all 4 processes keeps them consistent,
and changing it means editing one place instead of 4 copies.

### Pieces

1. **`src/db.js`** (new, ~3 lines): creates and exports one `PrismaClient`.
2. **13 files**: replace `new PrismaClient()` with `require('../db')` (path per file).
3. **`src/utils/shutdown.js`** (new): `onShutdown(name, cleanup, { timeoutMs = 10000, exit })`.
   A second signal while stopping is ignored. If `cleanup` throws or runs over the cap, it
   still exits (exit code 1 instead of 0) so Railway never waits on a stuck process.
4. **`src/app.js`**: keep the `server` returned by `app.listen`, register `onShutdown('api', ...)`.
5. **`deliveryWorker.js`**: the old `shutdown()` is split into `drain()` (stop taking messages,
   wait for in-flight, capped) and the exit. A lost connection still drains then exits `1`, as
   today. `SIGTERM` goes through `onShutdown` → `stop()` (drain, close the connection) →
   `$disconnect()` → exit `0`.
6. **`retryPoller.js`, `recoveryScan.js`**: keep the interval id and the running tick's promise,
   so cleanup can wait for it.
7. **Worker `channel.prefetch(10)`** (§7 decision 2).

### Railway settings Christopher must check (code alone isn't enough)

- **Start commands.** DEPLOY.md says the services start with `npm run start:*`. Depending on how
  Railway runs that, `SIGTERM` may reach `npm` or a shell and never reach `node`. Safest: set
  each service's start command to `node src/...` directly (the commands in the Dockerfile
  comment). Verify in the deploy logs that our "shutting down" line appears.
- **Draining time.** Railway waits a configurable time between `SIGTERM` and force-kill. If it
  is shorter than our cap, the cleanup gets cut off. Check the value in Settings and set it to at
  least 15s for the API and worker. (I haven't confirmed Railway's default; check, don't
  assume.)

### Not in scope

- Publisher confirms, `attemptCount` read before claim, DB-clock claim (BACKLOG, Delivery).
- A `/health` that reports "shutting down" to the load balancer.

---

## 4. Data model changes

None.

---

## 5. Failure modes

| Case | What happens |
|---|---|
| A send takes longer than the 10s cap | Process exits anyway. The message wasn't acked, so RabbitMQ puts it back. The claim hold makes the next worker wait, then `retryPoller` sends it. Same as today's behaviour, just rarer. `TIMEOUT_MS` is 5s, so a send normally finishes inside the cap |
| `SIGTERM` arrives twice | Ignored the second time |
| Cleanup throws (e.g. RabbitMQ already gone) | Logged, exit 1, Railway restarts as normal |
| Railway force-kills before cleanup ends | Same as today; the safety nets cover it |
| A test imports a store and never disconnects | Same as today: Jest's open-handle warning. Tests can now close it with `require('../src/db').$disconnect()` |

---

## 6. Test plan

### Automated (Jest)

- `tests/shutdown.test.js` (new, no DB): cleanup runs once on two signals; exit code 0 on success;
  exit code 1 when cleanup throws; exit code 1 when cleanup runs past the cap.
- `tests/deliveryWorker.test.js`: a signal while a send is in flight waits for it to finish, then
  exits 0; a message that arrives after the signal is left unacked.
- `tests/db.test.js` (new, tiny): two different modules get the **same** client object.
- Full `npm test` green.

### Manual, local (proves Done means)

1. Start the worker, point an endpoint at a local server that waits 3s before answering.
   Send an event, then press Ctrl+C on the worker within the 3s.
   **Expect:** the log says it's finishing 1 delivery, the endpoint gets exactly **one** request,
   the delivery is `delivered`, the process exits.
2. Start the API, then in `psql`:
   `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database();`
   Fire 50 events in a loop. **Expect:** the count stays within one pool's size.

### Production, after deploy

- Redeploy while the n8n flow is receiving. **Expect:** "shutting down" lines in the old
  deployment's logs, no duplicate messages in Telegram.

---

## 7. Decisions

1. **Options:** 6-A + 7-B.
2. **Worker prefetch:** included, `channel.prefetch(10)`.
3. **Shutdown cap:** 10s. Railway's draining time must be at least ~15s for this to matter.
4. **Pool size (from code review):** with one pool per process, the circuit breaker's
   `FOR UPDATE` transaction competes with up to 10 parallel deliveries, and Prisma gives up on a
   transaction after waiting 2s for a connection (P2028). Not lost, but ~60s late. Chosen: set
   `connection_limit=20` on the Postgres URL in Railway (DEPLOY.md), no code change. Rejected:
   leaving the default and watching the logs.
