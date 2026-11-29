# Delivery worker survives a RabbitMQ drop — Design

> **Status:** Accepted (2026-11-29)
> **Related:** [ARCHITECTURE.md](./ARCHITECTURE.md), [QUEUE_DECISION.md](./QUEUE_DECISION.md), [BACKLOG.md](./BACKLOG.md), `src/workers/deliveryWorker.js`, `src/config/rabbitmq.js`

---

## 1. Problem

When the worker loses its RabbitMQ connection, it stops consuming but the process stays up.
`src/workers/deliveryWorker.js:23` logs "will reconnect", but nothing reconnects. Because the
process never exits, Railway sees nothing wrong and doesn't restart it. Webhooks pile up in the
queue and go nowhere until someone reads the logs and clicks restart.

CloudAMQP drops connections for normal reasons too (maintenance, broker restarts, network blips),
so this will happen in production, not just in theory.

**Done means** (what a customer receiving webhooks sees):

1. After a RabbitMQ drop, webhooks start arriving again on their own. Nobody reads a log or
   clicks restart.
2. No webhook is lost. Every event sent during or before the drop is delivered.
3. Webhooks that were held up by the drop arrive within about 1 minute of RabbitMQ being reachable
   again.

### What already works, and what doesn't

Reading the code, the queue side is already safe. The problem is the worker:

| Part | During a drop | Why |
|---|---|---|
| Messages already in the queue | Safe | Queue is `durable`, messages are `persistent` (`rabbitmq.js`) |
| Message the worker had taken but not acked | Safe | The broker puts unacked messages back when the connection dies |
| API publishing new events | Recovers | `rabbitmq.js` reconnects every 3s. A publish that fails marks the event `queue_failed`, and `recoveryScan` picks those up on its next 60s tick |
| `retryPoller` / `recoveryScan` | Recover | Same `rabbitmq.js` reconnect, and they re-query Postgres each tick |
| **Delivery worker** | **Deaf forever** | Its own connection code (not `rabbitmq.js`) has no reconnect |

So goal 2 (nothing lost) mostly holds already. What breaks is goals 1 and 3: everything waits
for a human.

### A second, hidden delay: slow detection

Not every drop closes the socket cleanly. If the network dies silently (a "half-open" connection),
the only thing that notices is the AMQP heartbeat. We don't set one, so amqplib accepts the
server's value (`node_modules/amqplib/lib/connection.js:162`). RabbitMQ's default is 60s, and
amqplib only gives up after **two** missed intervals (`heartbeat.js:62`). That means about
**2 minutes before the worker even knows** the connection is gone. On its own that breaks goal 3,
whatever we do after detection.

---

## 2. Options considered

### Option A: Exit on disconnect and let Railway restart the process

On connection `close` or `error`, or channel `close`, stop taking new messages, let in-flight
deliveries finish (with a cap), then `process.exit(1)`. Railway's restart policy starts a fresh
process, which connects from scratch.

- ✅ Very little code. There's one path for "connected" and one for "not connected": the fresh
  process.
- ✅ A fresh process can't carry stale state (old channel, old consumer, half-registered
  listeners).
- ✅ The same exit path is what SIGTERM handling needs later (Tier 1 #6). We build it once.
- ❌ It depends on Railway actually restarting. With **On Failure + max 10 retries**, a CloudAMQP
  outage longer than about 10 crash-loops leaves the worker dead for good, which is the original
  problem again. Needs restart policy **Always** (see §3).
- ❌ Each restart costs a few seconds of boot time (Node + Prisma). That still fits in 1 minute.

### Option B: Reconnect inside the process

On `close`, wait with backoff, reconnect, create a new channel, set prefetch again, register the
consumer again. Keep the process alive.

- ✅ Doesn't depend on the platform's restart policy. Rides out a long broker outage on its own.
- ❌ More states to get right, and each one is a real bug if missed:
  - `close` and `error` can both fire, which starts two reconnect loops and gives two consumers.
  - **Delivery tags belong to the channel that issued them.** A delivery that was in flight when
    the old channel died will finish and call `ack` on the dead channel. If that ack lands on the
    *new* channel instead, RabbitMQ closes it with `PRECONDITION_FAILED`, which is another drop
    we caused ourselves.
  - Every listener and setting (prefetch, consumer, `assertQueue`) has to be applied again on each
    reconnect.
- ❌ `src/config/rabbitmq.js` shows how easy it is to get this wrong: it reconnects the
  connection but never registers consumers again. Pointing the worker at it as-is would bring the
  same bug back in a different form.

### Option C: Health check endpoint and let the platform restart unhealthy workers

The worker reports "consumer alive" over HTTP. The platform restarts it when that fails.

- ✅ Catches *any* kind of stuck worker, not only queue drops.
- ❌ **To verify, but I believe Railway health checks only run during a deploy** to decide when a
  new version is ready. They aren't an ongoing liveness probe, so they wouldn't catch a worker
  that goes deaf hours later. On Kubernetes this would be the standard answer. On Railway it
  doesn't work by itself.
- ❌ Adds an HTTP server to a process that otherwise has none.

---

## 3. Chosen approach: Option A, with a short heartbeat and restart policy Always

**Why A:** the bug is "a process stuck in a bad state". The surest way out of a bad state is to
not have one: exit and start clean. Option B's extra states (the double reconnect, a stale ack on
a new channel) are exactly the kind of bug that passes local tests and fails at 3am. Option A also
gives us the shutdown path that deploys need anyway. Its one real weakness, depending on Railway's
restart policy, is a setting we control and can pin in code.

The approach has four parts:

1. **Notice every way the connection can die.** Listen to connection `close`, connection `error`,
   and channel `close`. Treat all of them as "shut down". Today only connection `close` is
   handled. A channel can close on its own (for example after a bad ack) while the connection
   stays up.
2. **Exit cleanly, not abruptly.** On a drop:
   1. stop taking new messages;
   2. wait for in-flight `handleDelivery` calls to finish, up to a cap of about 10s (HTTP timeout
      is 5s, plus DB writes);
   3. `process.exit(1)`.

   Waiting matters: it lets a delivery that's halfway through write its result to Postgres
   instead of being killed between "HTTP sent" and "status saved". Their acks will fail because
   the channel is gone. That's fine: the broker redelivers those messages, and part 4 handles the
   redelivery.
3. **Short heartbeat.** Connect with `heartbeat=15`. A silent network death is then noticed within
   about 30s (2 × 15s), instead of about 2 minutes.
4. **Restart policy Always, set in the Railway dashboard** for the worker service, with no retry
   cap. Railway's `railway.json` config-as-code is deprecated (existing files work until
   2026-12-01, and new services can't opt in), so it isn't used. Moving the policy into Railway's
   newer infrastructure-as-code is a separate change.

Also, because it's the same code and the same failure: wrap `JSON.parse` inside the `try` so a bad
message gets nacked instead of throwing out of the consumer callback.

### Latency budget for goal 3

| Step | Worst case |
|---|---|
| Notice the drop (clean close / silent death) | ~0s / ~30s |
| Finish in-flight deliveries, then exit | ≤ 10s |
| Railway restarts, Node + Prisma boot, connect | ~5–15s (**to measure**, §6) |
| **Total** | **~45–55s** |

This is tight against 1 minute in the silent-death case. If the measured restart time turns out
slower, the first thing to cut is the heartbeat (10s gives about 20s detection).

### Not in scope

- Moving the worker onto `src/config/rabbitmq.js`. That module needs consumer re-registration
  first (Option B's problems). It would be its own change.
- Publisher confirms on the API side (see §5, failure mode F6).

---

## 4. Data model changes

None. No schema change and no migration. The fix is entirely in how the worker process handles its
connection, plus the Railway restart-policy setting.

---

## 5. Failure modes

| # | What happens | Result | Customer sees |
|---|---|---|---|
| F1 | Broker closes the connection cleanly (maintenance) | `close` fires → drain → exit → restart | Delay of ~15–25s, nothing lost |
| F2 | Network dies silently (half-open TCP) | Heartbeat timeout in ~30s → same path | Delay up to ~55s, nothing lost |
| F3 | CloudAMQP is down for 10 minutes | Worker crash-loops until the broker is back. Messages wait in the durable queue | Delay ≈ outage + <1 min, nothing lost. **Only true if the restart policy is Always** |
| F4 | Drop happens after the HTTP POST succeeded but before ack | Drain lets the status write finish. Ack fails, broker redelivers the message, and the worker skips it because the delivery is no longer `pending` and due | Once, no duplicate (since the claim, see §5 note) |
| F5 | Process is killed before the status write (drain cap hit, OOM) | The redelivered message is skipped, because the delivery is still inside its 60s claim hold. Once the hold runs out, `retryPoller` re-publishes it (next 30s tick) | Late by up to ~90s. A duplicate only if the POST had already gone out: this is at-least-once delivery, and receivers dedupe on `X-Postie-Event-Id` |
| F6 | API publishes in the instant before its own connection dies | `sendToQueue` "succeeds" into a dead socket. Event stays `received`, and `recoveryScan` picks it up after 5–8 min | Not lost, but **late by more than 1 minute**. Rare. Fixing it needs publisher confirms on the API, which is out of scope here and goes in BACKLOG |
| F7 | Only the channel closes, connection stays up | Channel `close` listener → same exit path | Same as F1 |
| F8 | A worker that's crash-looping fills logs | Each restart logs one "connection lost" line | Not visible to customers. Fine |

**Duplicates got worse, not better.** While the worker is deaf, `retryPoller` keeps re-publishing
the same due deliveries every 30s, because publishing doesn't move `nextAttemptAt`. After a long
outage the queue can hold N copies of one delivery. Today the worker only skips `cancelled`
deliveries, so it would POST a `delivered` delivery again for each copy. Once the worker
recovers, that's a **burst of duplicate webhooks** to a customer. This bug isn't new, but a worker
that now really does come back after outages makes it show up.

*Fixed in the follow-up PR:* before sending, the worker claims the delivery with one conditional
update (`pending` and due → hold for 60s). Copies that lose the claim skip. The send itself is
capped at 5s in total, so it can't outlive the hold.

---

## 6. Test plan

Following our usual order: write the tests first and show them failing, then fix.

### Automated (Jest, `tests/deliveryWorker.test.js`)

Mock amqplib so the tests can fire `close`/`error` events. Inject the exit function so tests
don't kill Jest.

1. Connection `close` → the exit function is called with code 1.
2. Connection `error` → exit is called **once** (not twice when `close` follows).
3. Channel `close` with the connection still up → exit is called.
4. A drop while a delivery is in flight → exit waits for `handleDelivery` to finish.
5. A drop while a delivery hangs → exit still happens after the drain cap.
6. A message with invalid JSON → nacked, consumer keeps running.
7. Connect is called with heartbeat 15.

### Manual, local (the test that proves "Done means")

Simulate Railway's restart with a shell loop: `while true; do npm run start:worker; sleep 2; done`.

1. **Clean drop:** send an event and see it delivered. `docker compose restart rabbitmq`. Send 5
   events during and right after the restart. Check that every one ends `delivered`, each has
   exactly one attempt, and note how long the restart took.
2. **Silent drop:** `docker pause` the rabbitmq container (the socket stays open but nothing
   answers). Send events. `docker unpause` after 20s. The worker should notice within about 30s,
   restart, and deliver everything. **Time the last delivery against the unpause.** This is the
   test for the 1-minute goal.
3. **Long outage:** `docker compose stop rabbitmq` for 3 minutes, then start it. The worker loops
   the whole time, and everything arrives within 1 minute of start.
4. **Duplicate check** (after open question 1 is decided): during a 2-minute outage, have one
   delivery that's due for retry. After recovery, the receiver should get it once, not 4 times.

### Results, local run (2026-11-29)

All 4 processes ran, the worker ran under a restart loop standing in for Railway, and a local
receiver counted webhooks.

- **Clean drop** (`docker compose restart rabbitmq`, 5 events sent during it): all 5 delivered,
  the last one 21s after RabbitMQ was back. Events published while the API's channel was down
  went `queue_failed` and were sent by `recoveryScan`.
- **Silent drop** (`docker compose pause rabbitmq` for 45s, 3 events sent during it): the
  heartbeat closed the worker's connection 32s after the pause, it exited with code 1 and
  restarted. All 3 delivered within 0.5s of unpause.
- Across both runs, 9 events and each one received exactly once.
- Not run: the 3-minute outage and the duplicate check (that one waits on the duplicate-guard PR).
  The clean-drop run already showed the worker crash-looping every 2s while RabbitMQ was down.

### Production, after deploy

In the CloudAMQP management UI, force-close the worker's connection. Watch Railway restart the
worker. Send a test event from the dashboard and confirm it's delivered. Write down the real
restart time and update the latency budget above.

---

## 7. Decisions

1. **Duplicate guard:** done in a separate follow-up PR (the claim, see the note under §5).
2. **Heartbeat:** 15s. It measured 32s detection locally, inside the budget.
3. **Railway restart policy:** dashboard, see §3 part 4.

Also added beyond the original list: the broker cancelling the consumer (`msg === null`) takes the
same exit path, and an ack on a dead channel is caught so it can't crash the drain.
