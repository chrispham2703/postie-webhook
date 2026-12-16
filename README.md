# Postie

A webhook delivery service — the piece of infrastructure that sits between "something happened in your app" and "the other systems that need to know about it," so the caller doesn't have to trust that every receiving server is online, fast, and reliable.

**Live:** [postiehooks.dev](https://postiehooks.dev) (dashboard) · [api.postiehooks.dev](https://api.postiehooks.dev) (API)

**[▶ 2½-minute explainer](https://postiehooks.dev/#explainer)** — animated, for anyone: what Postie does, how a webhook travels (Postie → n8n → Telegram), retries, the circuit breaker, security, and the honest limits.

**[▶ Watch the demo video](https://youtu.be/NSb37vj27fg)** — ~4 minutes, shows a real delivery, a real failure retrying, the circuit breaker pausing, and the code behind it.

> Full write-up of the design, and the trade-offs behind it, in [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) and [`docs/QUEUE_DECISION.md`](./docs/QUEUE_DECISION.md). Deploy steps in [`DEPLOY.md`](./DEPLOY.md).

## What it does

```txt
Client App
   |
   | POST /api/events  ("order.created")
   v
Postie API ---------- saves event -----------> PostgreSQL
   |                                                |
   | fans out to every matching Endpoint            | endpoint registered?
   v                                                 v
RabbitMQ  <----------------------------------  Delivery row created
   |
   | one job per Delivery
   v
Delivery Worker ----> signs request (HMAC) ----> Customer Endpoint
   |                                                |
   | success                                failure |
   v                                                 v
status: delivered                    Retry Poller (backoff ladder)
                                                     |
                                      still failing after 7 attempts
                                                     v
                                          status: failed_permanent (DLQ)

Endpoint disabled while a delivery is queued or waiting to retry:
it is cancelled at once and never sent -> status: cancelled (kept, not deleted)
(a send already in flight at that moment still finishes: delivered if it
succeeds, otherwise it stays cancelled and is never retried)

Meanwhile: Circuit Breaker watches each Endpoint's failure rate and
pauses delivery to it if it's clearly down, independent of any single
Delivery's own retry schedule.

Dashboard (React) <---- GET /api/dashboard/events ---- same PostgreSQL data,
reads via a logged-in user session (JWT), not the API key.
```

- **Event ingestion API** — `POST /api/events` validates the request, persists it, and fans it out to every `Endpoint` registered for that `Application` (matching on `filterTypes`), creating one `Delivery` row per match. If fan-out/publish fails, the event is marked `queue_failed` instead of silently disappearing (the DB write already succeeded by that point). Rate-limited (100/min per IP) since this is a public, unauthenticated-at-the-network-level endpoint.
- **Cursor-based pagination** on `GET /api/events` and the dashboard's event list — built on Prisma's cursor pagination rather than offset, so results stay correct even as new events are inserted concurrently.
- **A delivery worker** (`src/workers/deliveryWorker.js`) that consumes one queued job per `Delivery`, POSTs the event to the endpoint's real URL with an HMAC-SHA256 signature over the send time, event id and body (`X-Postie-Signature: t=...,v1=...`, see [`docs/VERIFYING_WEBHOOKS.md`](./docs/VERIFYING_WEBHOOKS.md)), and records every attempt as a `DeliveryAttempt`.
- **Retry with exponential backoff** — on failure the worker schedules the next attempt using the ladder in `docs/ARCHITECTURE.md` §5 (30s → 2m → 10m → 1h → 6h → 24h); a separate **retry poller** (`src/workers/retryPoller.js`) wakes up deliveries once their `nextAttemptAt` has passed. After 7 attempts (about 31 hours) a delivery is marked `failed_permanent` instead of retrying forever (the DLQ concept from §7, at the application level rather than a RabbitMQ dead-letter exchange).
- **Circuit breaker** (`docs/ARCHITECTURE.md` §8) — if an endpoint fails 5 times within a 60-second window, Postie pauses *all* delivery to it for 5 minutes, then sends exactly one probe call to decide whether to reopen. This is a different problem than retry/backoff: backoff paces one delivery's own retries, the breaker decides whether *any* call to a clearly-broken endpoint should go out at all. Window is anchored to the first failure in the streak, not the previous one — a steady trickle of occasional failures correctly never trips it.
- **Recovery scan** (`src/workers/recoveryScan.js`) — implements the design in `docs/ARCHITECTURE.md` §16: periodically re-fans-out events stuck at `queue_failed` or `received` for too long, capped at 3 attempts per event.
- **Blocks internal URLs (SSRF)** — an endpoint URL that points at a private or internal address
  (localhost, `10.x`, `192.168.x`, the cloud metadata address `169.254.169.254`, Railway's private
  network) is refused when it's registered and again at send time, so nobody can use Postie to
  reach inside its own network. See [`docs/SSRF_ENDPOINT_URLS.md`](./docs/SSRF_ENDPOINT_URLS.md).
- **Clean shutdown on every deploy** — each process handles `SIGTERM`: stop taking new work, finish
  what's in flight (10s cap), close RabbitMQ and the database, exit. One database connection pool
  per process. See [`docs/GRACEFUL_SHUTDOWN.md`](./docs/GRACEFUL_SHUTDOWN.md).
- **API key auth** for machine callers (`/api/events`, `/api/endpoints`, `/api/applications`) — every request needs `Authorization: Bearer <key>`, checked against a hash (raw keys are never stored). Requests are scoped per-organization: an `appId`/`Endpoint` id belonging to a different org 404s the same way a nonexistent one would, so a key can't be used to probe what other orgs have.
- **Human login + dashboard** — signup/login issues a JWT (`userAuth`), kept deliberately separate from the API key: a leaked browser session only affects one user and expires; it never touches the shared API key real integrations depend on.
- **React dashboard** (`frontend/`) — event list with a status filter (doubles as the dead-letter-queue view, filtered to `failed_permanent`) and pagination, an event detail page with the full delivery-attempt timeline, and a **"Send test event" button** — the same self-service test-webhook pattern Stripe and Twilio use, so anyone can verify their integration without external tooling.
- **Endpoint management API** (`POST/GET/PATCH /api/endpoints`) — customers register and update their own endpoints instead of a dev seeding them by hand. No hard delete: `Endpoint` cascades to `Delivery`, so removing one would erase delivery history — disabling (`PATCH { disabled: true }`) keeps the record.
- **A Postgres schema modeling the full multi-tenant shape** the system is designed to grow into — organizations, applications, endpoints, events, deliveries, delivery attempts, plans/subscriptions for billing — even where the application code doesn't fully exercise every table yet (see Roadmap below).

## Demo video

[Watch on YouTube](https://youtu.be/NSb37vj27fg)

A ~4-minute walkthrough: an event delivered successfully, a failed delivery
retrying with backoff, the circuit breaker pausing a dead endpoint (with the
actual code behind it), and a real delivery that exhausted every retry and
landed in the dead-letter view.

## Works with n8n

Postie delivers each event, signed, to any URL. [n8n](https://n8n.io) is one receiver that works
well. The workflow below is **an example you run yourself**, not a Postie feature: Postie's job ends
when your workflow answers 2xx.

**The example:** a nail salon's booking app sends `booking.created` to Postie, and Postie delivers
it to the owner's n8n. A Code node checks `X-Postie-Signature`. Claude Haiku 5.5 drafts a
confirmation for the customer, and code checks the draft. The owner reads it on Telegram and taps
Approve or Decline. Only an approved draft reaches the customer. If anything fails, the owner is
told to handle the booking by hand, and the customer gets nothing.

![Postie to n8n flow](./docs/postie-n8n-flow.png)

| Node | What it does | Code or AI |
|---|---|---|
| Webhook | Receives the delivery (Raw Body on) and answers through the Respond nodes | - |
| Verify signature | HMAC over `t.eventId.rawBody`, 5-minute window | Code |
| Signature valid? → Respond 200 / Respond 401 | Answers Postie before the slow part starts | Code |
| Read booking | Requires name, service, date and time; checks the date is real | Code |
| Basic LLM Chain + Anthropic Chat Model | Drafts the confirmation | **AI** |
| Check draft | Not empty, max 600 characters, has the name, date and time, no links | Code |
| Send message and wait for response (Telegram) | Shows the owner the draft with Approve / Decline | Human |
| If → Send to Customer / Not Sent | Approve sends the draft; Decline or no answer sends nothing | Code |
| Tell owner: handle by hand | Gets the error outputs of Read booking, the AI, Check draft and Send to Customer | Code |

**Import it:** [`examples/n8n-receiver.json`](./examples/n8n-receiver.json). After importing:
1. Add your own Anthropic and Telegram credentials to the model and Telegram nodes (the file has none).
2. In **Verify signature**, replace `PASTE_YOUR_ENDPOINT_SIGNING_SECRET_HERE` with your endpoint's
   `whsec_...` secret. Don't save a real secret in a file you share.
3. Replace `YOUR_OWNER_CHAT_ID` and `YOUR_TEST_CUSTOMER_CHAT_ID`. A Telegram group's id starts with
   `-`: keep the minus sign.
4. Start n8n with `NODE_FUNCTION_ALLOW_BUILTIN=crypto`, which the signature check needs.

**Set the Webhook node's Respond option.** n8n's default, **Immediately**, answers 200 before your
workflow runs. If the workflow then fails, Postie has already marked the event delivered and will
not retry. Either answer after the check with a **Respond to Webhook** node (as this example does),
or pick **When Last Node Finishes** for short workflows. In Postie, **delivered means your receiver
answered 2xx**; what happens after that is up to your workflow. This example answers early because
the owner may take hours to approve, so its error branch tells the owner instead of relying on a
retry.

**Known limit:** in this demo, n8n runs in Docker on my laptop, reached through a Cloudflare Tunnel
(`n8n.postiehooks.dev`). While the laptop is off, Postie keeps retrying for about 31 hours, then
gives up. A real salon would run n8n on an always-on server or on n8n Cloud.

The signature check on its own (Node.js, plus notes for n8n) is in
[`docs/VERIFYING_WEBHOOKS.md`](./docs/VERIFYING_WEBHOOKS.md). First time? Follow
[`docs/QUICKSTART.md`](./docs/QUICKSTART.md): signed webhook delivered in about 10 minutes.

## Screenshots

| Event list (status filter + pagination) | Event detail (fan-out to 2 endpoints, one delivered, one retrying) |
|---|---|
| ![Event list](./docs/screenshots/event-list.jpg) | ![Event detail](./docs/screenshots/event-detail.jpg) |

## Why these choices

- **RabbitMQ over Kafka** — Postie is a task queue problem (attempt a delivery, retry on failure, eventually give up), not a stream-processing problem. No replay requirement, no need for Kafka's operational overhead at this scale. Full reasoning in [`docs/QUEUE_DECISION.md`](./docs/QUEUE_DECISION.md).
- **PostgreSQL over a document store** — the data has real relational structure (one app has many endpoints, one event can fan out to many deliveries) that benefits from foreign keys and transactions rather than fighting against them.
- **React for the dashboard** — the UI is naturally a set of independent pieces (event list, event detail, status badge) that each manage their own slice of the screen; also the most in-demand frontend framework for the junior roles this project targets. Plain `useState`/props, no Context or external store — the dashboard is 4 screens deep at most, state only ever needs to pass down one level, so there's no prop-drilling problem to solve. Full write-up in `docs/ARCHITECTURE.md` §17.
- **At-least-once delivery** — Postie would rather deliver a webhook twice than lose it. Receivers are expected to dedupe on the `X-Postie-Event-Id` header, which is the same on every retry of an event. (`messageId` covers the other direction: it lets the *sender* retry `POST /api/events` without creating a second event.)
- **A modular monolith, not microservices** — this is a project built and operated by one person; premature service boundaries would add coordination overhead with no corresponding benefit yet.

## Design decisions, each with the "why"

| Decision | Why |
|---|---|
| **Retry with exponential backoff** (30s→2m→10m→1h→6h→24h) | A failing endpoint is often down *temporarily* — immediate retries waste effort and can worsen an outage; retrying forever at a fixed interval does too. Backing off gives the endpoint time to recover without the caller giving up. |
| **Circuit breaker, separate from backoff** | Backoff paces *one delivery's* retries. It doesn't stop 50 different deliveries from each independently hammering the same dead endpoint on their own schedules. The breaker tracks the endpoint itself and pauses everything to it at once — protecting worker capacity and not making a real outage worse. |
| **HMAC-SHA256 request signing** | Lets the receiving server verify a webhook genuinely came from Postie (and wasn't tampered with in transit) using a shared secret, without needing mutual TLS or an allowlist of source IPs. |
| **DLQ at the application level, not a RabbitMQ dead-letter exchange** | After 7 attempts a delivery is marked `failed_permanent` in Postgres rather than routed to a broker-level DLQ — keeps the "why did this fail" history (every attempt, status code, response body) queryable in the same place as the rest of the data, visible on the dashboard instead of needing separate queue tooling to inspect. |

## Stack

Node.js · Express · PostgreSQL + Prisma · RabbitMQ (amqplib) · React + Vite · axios · express-validator · Jest

## Running locally

```bash
docker compose up -d        # Postgres + RabbitMQ
npx prisma migrate deploy   # apply schema
node prisma/seed.js         # seed a test org/application/endpoint/api key (prints the key once)

npm run dev                        # API on :3000
npm run start:worker               # delivery worker, separate terminal
npm run start:retry-poller         # retry poller, separate terminal
npm run start:recovery-scan        # recovery scan, separate terminal
```

Or bring up the whole stack (API + all 3 workers + Postgres + RabbitMQ, migrated automatically) in one command: `docker compose up -d --build`.

Run the test suite with `npm test` (needs `docker compose up -d` running, and a `postie_test` database migrated + seeded — see `.env.test.example`). `npm run lint` runs ESLint.

## API

### Machine callers — `Authorization: Bearer <api key>`

| Endpoint | Description |
|---|---|
| `POST /api/events` | Create an event, fan it out to matching endpoints, publish for delivery. Optional `messageId` is unique per application: sending one again returns the original event with `200` and fans out nothing (a different `eventType`/`payload` on the retry is ignored). Rate-limited: 100/min per IP |
| `GET /api/events` | List events for your org, cursor-paginated (`?cursor=`, `?limit=`) |
| `GET /api/events/:id` | Fetch a single event, `404` if it doesn't exist (or belongs to another org) |
| `POST /api/endpoints` | Register an endpoint for one of your applications |
| `GET /api/endpoints` | List your org's endpoints |
| `GET /api/endpoints/:id` | Fetch a single endpoint |
| `PATCH /api/endpoints/:id` | Update url/filterTypes/description, or disable it. Disabling cancels deliveries still queued or waiting to retry; re-enabling doesn't resend them |
| `POST /api/applications` | Create an application |
| `GET /api/applications` | List your org's applications |
| `GET /api/applications/:id` | Fetch a single application |
| `GET /health` | Liveness check (no auth) |

### Human users — `Authorization: Bearer <JWT>` (from signup/login)

| Endpoint | Description |
|---|---|
| `POST /api/auth/signup` | Create an organization + the first user (`owner`) |
| `POST /api/auth/login` | Exchange email/password for a JWT |
| `POST /api/api-keys` | Mint a new API key (`owner`/`admin` only). Full key shown once |
| `GET /api/api-keys` | List your org's API keys (name/prefix only, never the raw key) |
| `DELETE /api/api-keys/:id` | Revoke a key (`owner`/`admin` only) |
| `GET /api/dashboard/events` | List events for the dashboard, with a `?status=` filter (`pending`/`delivered`/`failed_permanent`/`cancelled`) and pagination |
| `GET /api/dashboard/events/:id` | Full event detail: payload + every delivery's full attempt timeline |
| `POST /api/dashboard/events/test` | Send a canned test event to your first application's registered endpoints — the in-dashboard test trigger, no external tool needed |
| `POST /api/dashboard/applications` | Create an application from the dashboard (`owner`/`admin` only). Same applications as `/api/applications`, which stays API-key-only for customers' servers |
| `GET /api/dashboard/applications` | List your org's applications |
| `GET /api/dashboard/applications/:id` | Fetch a single application |
| `POST /api/dashboard/endpoints` | Register an endpoint for one of your applications (`owner`/`admin` only). The signing secret is in this response only, never again. Same endpoints as `/api/endpoints`, which stays API-key-only for customers' servers |
| `GET /api/dashboard/endpoints` | List your org's endpoints, optionally `?appId=` for one application. Never includes the secret |
| `GET /api/dashboard/endpoints/:id` | Fetch a single endpoint, without the secret |
| `PATCH /api/dashboard/endpoints/:id` | Update `url`, `description`, `filterTypes`, or `disabled` (`owner`/`admin` only). No delete: disable instead. Disabling cancels deliveries still queued or waiting to retry; re-enabling doesn't resend them or reset a paused circuit breaker |

## How this was built

Built with an AI coding agent under a deliberate review discipline — **the Three Gates**, non-negotiable on every agent-assisted change:

1. **Design gate** — a plan exists before the agent writes code.
2. **Review gate** — every changed line gets read; anything that can't be explained gets rewritten.
3. **Explain gate** — the change has to be defensible cold, no notes.

In practice: a `code-reviewer` subagent runs on every meaningful diff — it's caught a real secret-exposure bug (an HMAC signing secret being returned on every endpoint list/get, not just at creation) before it shipped. The circuit breaker's trickiest bug — two concurrent deliveries could both read "the pause just expired" and both fire a live probe call at once, instead of exactly one — came up during the review/explain gates directly rather than an automated pass, and got fixed with row-level database locking (`SELECT ... FOR UPDATE`) once I could explain back why the race existed. Full process notes, the failure log, and the sceptical take on where AI assistance helps vs. where it doesn't: [`docs/AI_WORKFLOW.md`](./docs/AI_WORKFLOW.md).

## Known limits

Gaps I know about and chose not to fix yet. The full list is in [`docs/BACKLOG.md`](./docs/BACKLOG.md).

- **At-least-once, so duplicates are possible.** A crash, or a deploy that runs past the 10s
  shutdown cap, can deliver a webhook twice. Receivers dedupe on `X-Postie-Event-Id`.
- **A login keeps its role for up to 7 days.** `userAuth` trusts the role inside the JWT, so a
  removed user or a demoted admin keeps their old access until the token expires. Fix: short-lived
  access tokens plus a refresh token that re-checks the database.
- **No automatic database backups.** Railway's Hobby plan doesn't include them. Manual `pg_dump`
  steps are in [`DEPLOY.md`](./DEPLOY.md).
- **Billing is modeled, not built.** `Plan`/`Subscription`/`UsageRecord` exist in the schema only.

## License

MIT. See [`LICENSE`](./LICENSE).
