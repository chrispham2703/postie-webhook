# Retry Ladder: the Last 24h Step Is Never Used — Design

> **Status:** Accepted (2026-12-03): Option A
> **Branch:** `fix/retry-ladder-attempts`
> **Related:** [ARCHITECTURE.md](./ARCHITECTURE.md) §5 (the ladder), [LANDING_PAGE.md](./LANDING_PAGE.md) Q1 (where this was found), [TEST_PLAN.md](./TEST_PLAN.md)

---

## 1. Problem

**Brief (Christopher, 2026-12-03)**

- **Problem:** When an endpoint stays down, Postie gives up after about 7 hours (6 attempts), not
  about 31 hours as the docs say. The last 24h wait is never used, so a receiver that is down
  overnight loses the webhook.
- **Where:** `src/utils/backoff.js` (`MAX_ATTEMPTS`), `src/workers/deliveryWorker.js:295`,
  `tests/backoff.test.js`, `tests/deliveryWorker.test.js`
- **Done means:**
  - When attempt 6 fails, the delivery stays `pending` and the next retry is about 24h later.
  - When attempt 7 fails, the delivery is `failed_permanent` and the owner gets the alert email.
  - README, `ARCHITECTURE.md` §5 and `CLAUDE.md` say what the code does: 7 attempts over about
    31 hours.

## 2. What exists today (checked in code, 2026-12-03)

- **The ladder** (`backoff.js`): 6 delays, `[30s, 2m, 10m, 1h, 6h, 24h]`.
  `getDelayMs(n)` returns the wait after attempt `n` fails, so `getDelayMs(6)` = 24h and
  `getDelayMs(7)` = `null`.
- **The cap:** `MAX_ATTEMPTS = LADDER_MS.length`, so 6.
- **The stop rule** (`deliveryWorker.js:295`):
  `if (blocked || attemptNum >= MAX_ATTEMPTS || delayMs === null)` → `failed_permanent`.
  `attemptNum` is `delivery.attemptCount + 1` (line 268).
- **The bug:** 6 waits sit *between* attempts, so they need 7 attempts. The cap counts waits
  instead of attempts. Attempt 6 fails, `6 >= 6` is true, and the delivery stops before the 24h
  wait is ever used. The same off-by-one is in the comment on line 2 of `backoff.js`.
- **Confirmed by experiment** (throwaway test, deleted afterwards): attempt 5 failed → `pending`,
  next retry in 6.00h. Attempt 6 failed → `failed_permanent`, no retry.
- **Why no test caught it:** `tests/deliveryWorker.test.js:76` starts at
  `attemptCount = MAX_ATTEMPTS`, so it tests an attempt *past* the end, never the last real
  one. `tests/backoff.test.js` checks `getDelayMs(6)` = 24h, but nothing checks that the worker
  ever asks for it.
- **The docs disagree with each other:** README lists the 24h step (lines 52, 106) but also says
  "after 6 attempts" (lines 32, 52, 109). `ARCHITECTURE.md` §5 and `CLAUDE.md` list the 24h step
  with no attempt count.
- **Other paths that touch a waiting delivery** (unchanged by this fix, already handle 6h waits):
  `retryPoller` sends `pending` deliveries whose `nextAttemptAt` has passed. A paused circuit
  breaker moves `nextAttemptAt` without using an attempt. Disabling the endpoint cancels a
  waiting delivery. The signature timestamp is taken per attempt (`SIGNATURE_TIMESTAMP.md`),
  so a retry 24h later still passes the receiver's 5-minute window.

**Total retry time after the fix:** 30s + 2m + 10m + 1h + 6h + 24h ≈ **31h 12m**.

## 3. Options

### Option A: `MAX_ATTEMPTS = LADDER_MS.length + 1`

One line in `backoff.js`. The name now means what it says: the number of attempts, which is one
more than the number of waits.

- **+** Smallest change. The worker and both test files keep using `MAX_ATTEMPTS` as they do
  now.
- **+** Still computed from the ladder, so adding or removing a rung later moves the cap with it.
- **−** The worker still has two stop rules that must agree (`attemptNum >= MAX_ATTEMPTS` and
  `delayMs === null`). After the fix they agree, but they're still two places to get right.

### Option B: delete the `MAX_ATTEMPTS` check in the worker, let the ladder decide

Change line 295 to `if (blocked || delayMs === null)`. The delivery stops when there's no
next wait.

- **+** One stop rule instead of two. The two-rules setup is exactly what let this bug happen.
- **−** "When do we give up?" becomes indirect: you have to know that `getDelayMs` returns
  `null` past the end. `MAX_ATTEMPTS` says it by name.
- **−** The tests use `MAX_ATTEMPTS` to set up deliveries, so it has to stay exported anyway (as
  `length + 1`). You end up with Option A's line plus a worker change.

### Option C: keep the code, fix the docs (6 attempts, ~7 hours)

Drop the 24h step from the ladder and the docs, so everything agrees with today's behavior.

- **+** No behavior change in production.
- **−** A receiver that is down overnight (more than 7 hours) loses the webhook. That's the
  failure the brief is about.
- **−** Christopher already rejected this in `LANDING_PAGE.md` Q1.

## 4. Recommendation (the agent's, for you to accept or reject)

**A.** It fixes the counting in the one place it's wrong, and B ends up needing A's line anyway.
B's real point (two stop rules) is worth a comment next to line 295 saying the two must agree,
but not a second code change. C is the bug the brief asks to fix.

**Christopher's decision (3 sentences: what I chose / why the others lose / what it costs):**

> I chose A. B loses because the system stops being clear: you can't tell from the code when the
> last attempt is. C loses because it accepts the bug and leaves the 6h wait as the end.
> The cost: the worker still has two stop rules, and they must always agree.

## 5. Design (if A)

| File | Change |
|---|---|
| `src/utils/backoff.js` | `MAX_ATTEMPTS: LADDER_MS.length + 1`. Fix the line-2 comment: 6 waits, 7 attempts |
| `src/workers/deliveryWorker.js` | No logic change. One-line comment at line 295: the two stop rules must agree (Q2) |
| `tests/backoff.test.js` | Add: `MAX_ATTEMPTS` is 7. Add: `getDelayMs(MAX_ATTEMPTS)` is `null` (no wait after the last attempt) |
| `tests/deliveryWorker.test.js` | Add the boundary tests in §8. Change the test at line 76 to start at the last real attempt (`MAX_ATTEMPTS - 1`), not past it |
| `README.md` | Lines 32, 52, 109: "6 attempts" → "7 attempts (about 31 hours)" |
| `docs/ARCHITECTURE.md` §5 | Under the ladder: "7 attempts in total, about 31 hours, then `failed_permanent`" |
| `docs/ARCHITECTURE.md` §7 | DLQ example: add "Attempt 7 fails" (found in review) |
| `CLAUDE.md` | Landmine line: add "7 attempts, ~31h" after the ladder |
| `docs/LANDING_PAGE.md` | §2 claims table: update the ladder row to 7 attempts / ~31h |
| `docs/BACKLOG.md`, `docs/AI_WORKFLOW.md` | "Alert emails" section and Entry 10, already written (Q4) |

`README.md` already has an unrelated uncommitted change (F5 domain). Only the ladder lines go in
this PR.

## 6. Data model changes

**None.** `Delivery.attemptCount` and `nextAttemptAt` already exist. No migration.

## 7. Failure modes

| What happens | Effect | Handling |
|---|---|---|
| Deliveries already `failed_permanent` after 6 attempts, before the deploy | They stay failed. They are not revived | Accepted: production data is test-only. No backfill |
| Deliveries waiting for retry when the deploy lands | They just follow the new rule. One that fails attempt 6 after the deploy now waits 24h instead of stopping | Wanted behavior. Nothing to do |
| The alert email comes about 24h later than today | The owner learns about a dead endpoint about 31h after the first failure | Already logged in BACKLOG "Alert emails" (earlier alert idea) |
| A receiver gets an event up to ~31h old | It may act on stale data | At-least-once delivery already allows late events. Receivers can check the event's creation time. Signature `t` is per attempt, so verification still passes |
| More waiting rows in Postgres | Each dead endpoint keeps its deliveries `pending` 24h longer | Small at current volume. The poller query filters on `nextAttemptAt`, which has an index (`@@index([nextAttemptAt])`), so waiting rows don't slow it down |
| BACKLOG "`attemptCount` is read before the claim" | A race can repeat one rung | Unchanged by this fix. Still in BACKLOG |
| A paused circuit breaker during the 24h wait | `nextAttemptAt` may move, no attempt used | Same as for the 6h wait today |

## 8. Test plan

### Automated

`tests/backoff.test.js`:

1. `MAX_ATTEMPTS` is 7, one more than the number of waits.
2. `getDelayMs(MAX_ATTEMPTS)` is `null`: there's no wait after the last attempt.

`tests/deliveryWorker.test.js` (real Postgres, `httpbin.org/status/500` like the existing tests):

3. **Attempt 6 fails** (`attemptCount = 5`) → `pending`, `attemptCount` 6, `nextAttemptAt`
   between 23.5h and 24.5h from now. *This is the test that would have caught the bug.*
4. **Attempt 7 fails** (`attemptCount = 6`, i.e. `MAX_ATTEMPTS - 1`) → `failed_permanent`,
   `nextAttemptAt` null. (Replaces the start point of the existing test at line 76.)
5. **Alert email** (Q3): with `src/utils/email` and the owner lookup mocked, attempt 6
   failing sends no email, and attempt 7 failing sends exactly one.
   *Changed while building:* the doc first said "create a real owner user and mock the email
   module file-wide". A file-wide `jest.mock` broke the existing SSRF alert test, which mocks
   the same module its own way (`jest.isolateModules` + `doMock`, with a fake owner). The new
   tests use that same pattern instead, so no real user is created.

Full `npm test` green.

**Mutation check (by hand):** set `MAX_ATTEMPTS` back to `LADDER_MS.length` → test 3 goes red
(it gets `failed_permanent` instead of `pending`), and test 1 goes red.

### Manual (local, no 31-hour wait)

1. `docker compose up -d`, run the API, `start:worker` and `start:retry-poller`.
2. Create an endpoint pointing at `https://httpbin.org/status/500` and send one event.
3. In `psql`, jump the delivery to its last two attempts:
   `UPDATE deliveries SET "attemptCount" = 5, "nextAttemptAt" = now() WHERE id = '<id>';`
4. Within one poller tick, the worker log shows the delivery back to `pending`. In `psql`,
   `nextAttemptAt` is about 24h ahead.
5. `UPDATE deliveries SET "nextAttemptAt" = now() WHERE id = '<id>';` → the log shows
   `failed_permanent after 7 attempts`. The dashboard timeline for that event shows the attempts.

## 9. Open questions (answer each before build)

- **Q1 — Option.** ✅ A.
- **Q2 — Comment at line 295.** ✅ Add it: the two stop rules must agree.
- **Q3 — Alert email test (§8 test 5).** ✅ Yes, with email and owner lookup mocked (see §8
  test 5 for why it's not a real owner user).
- **Q4 — BACKLOG "Alert emails" and `AI_WORKFLOW.md` Entry 10.** ✅ Same PR.
