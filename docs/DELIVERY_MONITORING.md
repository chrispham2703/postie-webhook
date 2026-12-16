# Delivery Monitoring: Tell Christopher When Deliveries Stop

> **Status:** Built 2026-12-16 (option C, email). Waiting for Christopher's review and M1–M6.
> **Branch:** `feat/delivery-monitoring`
> **Related:** `ARCHITECTURE.md` (the 4 processes), `ALERT_EMAIL.md` (the same Resend sender and
> "claim with one update" pattern), `WORKER_RECONNECT.md`, `LAUNCH_READINESS.md`

## 1. Problem

In December, Railway stopped Postie's services after a missed payment. Events stayed "pending" and
nobody was told. Christopher found out only by testing by hand. Customers' servers send events at
any hour, so "I'll notice when I click Send test event" doesn't cover them. Today:

- `GET /health` (`src/routes/health.js`) checks only that the API can reach the database. It says
  nothing about the three workers. UptimeRobot calls it every 5 minutes (`DEPLOY.md` step 8), so
  it catches the API or the database going down, but not a stopped worker.
- Nothing watches the workers. If `deliveryWorker`, `retryPoller` or `recoveryScan` stops, nothing
  fails loudly: deliveries just wait.
- The alert email (`ALERT_EMAIL.md`) goes to *customers* about *their* endpoints. Nothing tells
  *Christopher* that *Postie itself* is broken.

**Done means (Christopher's brief; changed from Telegram to email on 2026-12-16):**
1. When I stop the delivery worker on Railway, I get an email within 10 minutes.
2. When a delivery has been "pending" for more than 10 minutes, I get an email with how many are
   stuck.
3. When everything works, I get no emails. When it recovers, I get an "all clear" email.

These emails go only to Christopher, who runs Postie. Customers never see them, and they don't
need Telegram or anything else.

### What "stuck" must mean (verified in the code)

"Pending for more than 10 minutes" can't be read literally. A delivery waiting for its 1-hour or
24-hour retry is `pending` too, and that's normal. Read from the code:

| A pending delivery with… | Means | Stuck? |
|---|---|---|
| `nextAttemptAt = null` | New, sitting in the queue for the worker (`createDeliveries`) | Only if it was created more than 10 min ago |
| `nextAttemptAt` in the future | Waiting for a retry (backoff), or the circuit breaker paused its endpoint (`deliveryWorker.js:211` sets it to `pausedUntil`), or the worker holds it for 60 s (`CLAIM_HOLD_MS`) | No |
| `nextAttemptAt` in the past | Due. `retryPoller` requeues due deliveries every 30 s | Only if it was due more than 10 min ago |

So: **stuck = `status = 'pending'` and it should have been attempted more than 10 minutes ago.**
That's `nextAttemptAt < now − 10 min`, or `nextAttemptAt is null and createdAt < now − 10 min`.
Cancelled (disabled endpoint), delivered and `failed_permanent` rows never count.

This one query catches more than "the worker stopped": RabbitMQ down, `retryPoller` down, or a
worker that's alive but can't keep up all show up as stuck deliveries.

### What it can't catch on its own

- **A stopped worker when there's no traffic.** No events means nothing gets stuck, so Done 1
  needs a separate signal: a heartbeat.
- **All of Railway down** (the December case). Any checker that runs on Railway stops too, so
  it can't send the email. This needs something **outside** Railway.

## 2. Options

### A. A watchdog inside Postie that sends the email

Each worker writes a heartbeat to Postie's database every minute. A watchdog loop checks the
heartbeats and the stuck query every minute, and emails Christopher through the Resend sender
Postie already uses (problem, then all clear).

- **+** All in our code, fully tested, and the email says exactly what's wrong
  ("deliveryWorker silent for 4 min, 12 stuck deliveries").
- **+** No new outside service.
- **−** **Fails the December case.** When Railway stops everything, the watchdog stops too and
  says nothing. This is the outage that started this work.

### B. An outside uptime checker polls a new health endpoint

A new `GET /health/deliveries` returns 503 when a heartbeat is old or something is stuck. An
uptime service (for example UptimeRobot, free plan: email alerts, a check every 5 minutes) calls
it and emails on down and on up.

- **+** Catches the December case: if Railway is down, the endpoint doesn't answer, which also
  counts as down.
- **+** Little code: the endpoint and the heartbeats. "All clear" comes free from the service.
- **−** The email is the service's generic "Postie is DOWN". It doesn't say *how many* are stuck,
  so Done 2 is only half met (you'd open the endpoint to see the count).
- **−** A public endpoint that shows Postie's internal state, unless it's protected with a token.
- **−** Up to 5 minutes between checks, plus up to 3 minutes before a heartbeat counts as old.
  That still fits inside 10 minutes, but with little to spare.

### C. Option A, plus an outside dead man's switch for the watchdog itself *(agent's view)*

Option A's watchdog, plus one more line: after each **successful** check, the watchdog pings an
outside service ([healthchecks.io](https://healthchecks.io), free tier). If the pings stop for 5
minutes, healthchecks.io emails "Postie watchdog is down". When the pings come back, it emails
"up". Email is its default, so there's nothing to connect.

- **+** Detailed emails with counts from our own code (Done 1, 2, 3).
- **+** The December case is covered: Railway down → no pings → healthchecks.io emails.
- **+** Also covers "the watchdog can't reach the database": no successful check, no ping.
- **+** Nothing public: Postie only makes outgoing calls.
- **−** Emails come from two senders (Postie, healthchecks.io). In a full outage, you hear only
  from healthchecks.io, and without counts.
- **−** One more outside account, a free one.
- **−** More code than B: heartbeats, the watchdog and its state.

### D. Rejected without a full write-up

- **Railway's own alerts:** they say when a deploy fails, not when deliveries stop. They would
  not have fired in December either, because Railway itself stopped the services.
- **Alert from inside `deliveryWorker` when it fails:** a stopped process can't send anything.

## 3. Choice

**Christopher writes 3 sentences here: what I chose / why the other options lose / what it costs.**

> _(Christopher, 2026-12-16)_ I chose C: Postie's own watchdog emails me with the counts, and an
> outside dead man's switch emails me when the watchdog itself goes quiet. A misses the December
> outage, when all of Railway stopped, and B can't tell me how many deliveries are stuck and needs
> a public endpoint. It costs a free healthchecks.io account, two new tables and the most code of
> the three.

**Agent's view: C.** The reason this work exists is the December outage, and only B and C would
have caught it. Between them, only C says how many deliveries are stuck, and it exposes nothing.

## 4. Design (if C)

### 4.1 Heartbeats

Each of the three workers writes one row every 60 s:
`upsert worker_heartbeats (name, lastSeenAt = now)`.

- `deliveryWorker` waits for queue messages and has no loop of its own, so it gets a separate
  60 s timer. The heartbeat proves the process is alive and can reach the database. Whether it
  actually **consumes** the queue is caught by the stuck check.
- `retryPoller` and `recoveryScan` write it at the end of each tick (30 s and 60 s).
- A failed heartbeat write is logged and never stops the worker.
- On shutdown (`SIGTERM`), no final write. A deploy restart takes under a minute, which is less
  than the 3-minute threshold.

### 4.2 The watchdog

A function `checkOnce(now)` runs every 60 s:

1. Read the heartbeats. A worker is **silent** if its row is missing or older than **3 minutes**
   (3 missed beats, so one slow tick or a deploy restart doesn't alarm).
2. Count **stuck deliveries** with the query from §1, and find the oldest one's age.
3. Build the current **problem**, for example
   `{ silent: ['deliveryWorker'], stuck: 12, oldestStuckMin: 14 }`, or nothing.
4. Compare it with the saved state (§5) and decide what to send:

| Before | Now | Send |
|---|---|---|
| OK | Problem | Alert email: what's wrong + counts |
| Problem | Problem of a **different kind** (a new silent worker, or stuck goes from 0 to more than 0) | Update email |
| Problem | Same kind | Nothing (a reminder every hour, if Christopher wants one: Q2) |
| Problem | OK | All-clear email + how long it lasted |
| OK | OK | Nothing |

5. Claim the change in the state row first (one conditional update), then send. If Resend
   refuses, give the state back, so the next tick sends it again.
6. If steps 1–5 succeeded, ping healthchecks.io. If they threw (database down, a bug, or the email
   failed), **don't ping**, so healthchecks.io notices.

**Where it runs (Q1):** inside the `recoveryScan` process, as a second timer. Both are "look for
what's stuck" jobs, and that avoids a 5th Railway service. If `recoveryScan` stops, the pings stop
too, and healthchecks.io tells Christopher.

### 4.3 Emails (no customer data)

```
Subject: Postie: deliveries are not going out
- deliveryWorker: no heartbeat for 4 min
- 12 deliveries stuck, oldest 14 min
```
```
Subject: Postie: all clear (problem lasted 23 min)
```

Counts and worker names only. No URLs, payloads, org names or ids.

### 4.4 Sending

The same sender as the customer alert email (`src/utils/email.js`, Resend, from
`no-reply@postiehooks.dev`). Add one function, `sendOpsAlert({ subject, html })`, and put the
wording in `alertEmails.js` next to the existing emails.

- New config: `OPS_ALERT_EMAIL` (where the email goes) and `HEALTHCHECK_PING_URL`, in Railway's
  environment variables only. The `recoveryScan` service also needs the Resend variables that
  `deliveryWorker` already has. Railway sets variables per service.
- If `OPS_ALERT_EMAIL` is missing (local dev, tests), the watchdog logs "monitoring disabled" and
  does nothing.
- So the phone buzzes: turn on mail notifications for this address, or add a filter that marks
  emails from `no-reply@postiehooks.dev` with subjects starting "Postie:" as important.

### 4.5 Files

| File | Change |
|---|---|
| `prisma/schema.prisma` + migration | `WorkerHeartbeat`, `MonitorState` (§5) |
| `src/store/heartbeatStore.js` | Upsert and read heartbeats |
| `src/services/monitorService.js` | `checkOnce`: the queries, the decision table, the state, the ping |
| `src/utils/email.js`, `src/utils/alertEmails.js` | `sendOpsAlert` and the two emails' wording |
| `src/workers/deliveryWorker.js` | 60 s heartbeat timer, cleared on shutdown |
| `src/workers/retryPoller.js`, `src/workers/recoveryScan.js` | Heartbeat each tick; `recoveryScan` also runs the watchdog timer |
| `tests/monitor.test.js` | §7 |
| `DEPLOY.md` | The 2 new variables, the Resend variables on `recoveryScan`, the healthchecks.io setup |

`src/routes/health.js` does not change in option C.

## 5. Data model

```prisma
model WorkerHeartbeat {
  name       String   @id          // "deliveryWorker" | "retryPoller" | "recoveryScan"
  lastSeenAt DateTime
  @@map("worker_heartbeats")
}

model MonitorState {
  id           String    @id @default("postie")  // one row
  problemSince DateTime?                          // null = all OK
  problemKind  String?                            // e.g. "silent:deliveryWorker|stuck"
  lastSentAt   DateTime?
  @@map("monitor_state")
}
```

The state lives in the database, not in memory, so a restart doesn't send a second alert or lose
the all clear. If two watchdogs ever run at once (two replicas), the update claims the change with
`where: { problemKind: <old> }`, the same pattern as `claimAlert` in `alertService.js`, so only one
of them sends.

Nothing changes in existing tables.

## 6. Failure modes

| What goes wrong | What happens | Covered by |
|---|---|---|
| All of Railway stops (December) | No pings → healthchecks.io emails within ~6 min, and "up" when back | Dead man's switch |
| `deliveryWorker` stops | Heartbeat old after 3 min → email within ~4 min | Heartbeat |
| `retryPoller` or `recoveryScan` stops | Same. If it's `recoveryScan`, the watchdog stops too → healthchecks.io emails | Heartbeat / dead man's switch |
| RabbitMQ down, workers alive | Deliveries stuck → email at 10 min | Stuck query |
| Worker alive but too slow (big backlog) | Stuck → email. Correct: customers are getting late deliveries | Stuck query |
| Database down | Watchdog throws → no ping → healthchecks.io emails | Dead man's switch |
| Resend down or its daily limit reached | Email not sent, retried every minute, state given back. No ping either, so healthchecks.io emails after ~5 min | §4.2 steps 5–6 |
| The email lands in spam or the phone doesn't buzz | Christopher hears late | Mark the sender as not spam and turn on notifications (§4.4); checked in M1 |
| A deploy restarts a worker | Under 3 min, so no email | 3-min threshold |
| A delivery waiting for a 6 h retry | Not stuck (`nextAttemptAt` is in the future) | §1 query |
| Endpoint paused by the circuit breaker | Not stuck (`nextAttemptAt = pausedUntil`) | §1 query |
| healthchecks.io itself down | The full-outage case goes unseen. Accepted: a second outside service is overkill now | - |
| Clocks differ between Railway machines | Seconds at most. Thresholds are minutes | - |
| Email spam | One email per change of state, at most one reminder per hour | §4.2 table |

## 7. Test plan

**Automated (Jest, against the seeded test database; Resend and the ping are mocked):**

1. Stuck query: a new delivery 11 min old counts. One 9 min old doesn't. One with
   `nextAttemptAt` 1 h ahead doesn't. One due 11 min ago counts. `cancelled`, `delivered` and
   `failed_permanent` never count. (Scoped to rows the test creates, so leftover rows can't break
   it: the `retryPoller` lesson in `BACKLOG.md`.)
2. Silent worker: a heartbeat 4 min old → silent. 2 min old → fine. Missing row → silent.
3. The decision table, one test per row: OK → problem sends an alert. Same problem → sends
   nothing. Problem → OK sends the all clear with the duration. A new kind sends an update.
4. The email send fails → state not saved → the next check tries again.
5. Check throws → no ping. Check succeeds → one ping.
6. Missing `OPS_ALERT_EMAIL` → nothing sent, no crash.
7. Two `checkOnce` calls at the same moment → one email (the claim).
8. Heartbeat write fails → the worker keeps working.
9. The email text has counts and worker names only (no endpoint URLs or ids).

**Manual (Christopher, on live Railway):**

| # | Do | Expect |
|---|---|---|
| M1 | Stop `deliveryWorker` on Railway | Within 10 min, an email "deliveryWorker: no heartbeat", in the inbox (not spam), and the phone buzzes (Done 1) |
| M2 | While it's stopped, click "Send test event" and wait 10+ min | Update email "1 delivery stuck" (Done 2) |
| M3 | Start `deliveryWorker` again | The test event gets delivered, then an all-clear email with the duration (Done 3) |
| M4 | Stop all 4 Postie services | Within ~6 min, a healthchecks.io "down" email. Start them → "up" email |
| M5 | A normal day, including the failing httpbin endpoint retrying | No emails (Done 3) |
| M6 | Mutation check: change `10` to `100` minutes in the stuck query | Test 1 goes red. Revert |

## 8. PR scope

One PR: the migration, heartbeats in the 3 workers, `monitorService`, `sendOpsAlert`, tests, and
`DEPLOY.md`. No change to `/health`, the dashboard, the customer alert email or the n8n example.

## 9. Christopher's part

- Write §3.
- Create a free healthchecks.io account: one check with a 1 min period and 5 min grace. Email
  alerts are on by default. Put its ping URL in Railway (`HEALTHCHECK_PING_URL`).
- In Railway, set `OPS_ALERT_EMAIL` and copy the Resend variables to the `recoveryScan` service.
- Turn on mail notifications (or a filter) so the phone buzzes.
- Run M1–M6.

## 10. Questions before build

- **Q1. Where does the watchdog run?** In `recoveryScan` (agent's view: no new service), or as a
  5th Railway service (cleaner split, small extra cost)?
- **Q2. A reminder while still broken?** Every hour, or only on change and all clear?
- **Q3. Which address?** The address you log in to Postie with, or another one?
- **Q4. Are 10 minutes (stuck) and 3 minutes (silent) right?** Shorter alerts faster but makes
  false alarms during deploys more likely.

**Answers (Christopher, 2026-12-16):** Q1 inside `recoveryScan`. Q2 a reminder every hour while
it's still broken. Q3 the address I log in to Postie with. Q4 10 minutes and 3 minutes.
