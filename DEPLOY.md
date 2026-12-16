# Deploying Postie

Postie runs as 4 separate processes from the same Docker image, each with a different start command:

| Service | Command | Needs a public port? |
|---|---|---|
| API | `node src/app.js` (Dockerfile `CMD`, no override) | Yes |
| Delivery worker | `node src/workers/deliveryWorker.js` | No |
| Retry poller | `node src/workers/retryPoller.js` | No |
| Recovery scan | `node src/workers/recoveryScan.js` | No |

Start each one with `node` directly, not `npm run`. On a deploy Railway sends `SIGTERM` so the old
version can finish its work (`docs/GRACEFUL_SHUTDOWN.md`); through `npm` that signal may never
reach `node`. Also set each service's draining time (Settings → Deploy) to at least 15s: the code
takes up to 10s to finish, and Railway force-kills when the draining time runs out.

Each process shares one database connection pool (`src/db.js`). Add `?connection_limit=20` to the
end of the Postgres URL variable on all 4 services (`&connection_limit=20` if it already has a
`?`). Without it Prisma sizes the pool from the CPU count, which can be as small as 3 on a small
container: the worker's 10 parallel deliveries then wait for a connection, and the circuit
breaker's transaction gives up after 2s. 4 services × 20 = 80, under Postgres's default limit of
100.

All 4 need the same env vars: `DATABASE_URL`, `RABBITMQ_URL`, and (API only) `PORT`. The delivery
worker and the recovery scan also send email (step 10).

## Recommended platform: Railway + CloudAMQP

Why: Railway gives managed Postgres and lets each of the 4 processes above run as its own service from one repo/image, with no port exposed for the 3 background ones. Railway (and Render) don't offer managed RabbitMQ, so pair it with CloudAMQP's free tier ("Little Lemur") for the queue — takes 2 minutes to provision, gives you an `amqp://` URL to drop straight into `RABBITMQ_URL`.

## Steps

1. **CloudAMQP** — create a free "Little Lemur" instance, copy its AMQP URL → this is `RABBITMQ_URL`.
2. **Railway project** — create a project from this GitHub repo.
3. **Add a Postgres plugin** in Railway — it gives you `DATABASE_URL` automatically.
4. **Create 4 services** from the same repo, one per row in the table above, each with its own start command override (Railway lets you override the Dockerfile `CMD` per service). Only the API service gets a public domain/port.
5. **Set env vars** on all 4 services: `DATABASE_URL` (from step 3), `RABBITMQ_URL` (from step 1), `PORT` (API only, Railway sets this automatically).
6. **Migrations run automatically.** The API service has a **Pre-deploy command** set in Railway (Settings → Deploy): `npx prisma migrate deploy`. Railway runs it before every new deployment starts, so the live database always matches the code. If the migration fails, the new version doesn't start (per Railway's design; not yet tested here). Only the API service has this, so the 4 services don't all try to change the database at once. (Before this, migrations were run by hand, and forgetting once broke the live site; see `docs/AI_WORKFLOW.md` Entry 8.)
7. **Don't seed the live database.** `prisma/seed.js` creates an API key that is written in plain text in this public repo, so anyone could use it against a seeded live site. The seed is for local dev only. On the live site, create the org, app, endpoint and API key through the real signup flow.
8. **Uptime monitoring:** UptimeRobot checks `/health` every 5 minutes and emails me if it
    returns an error or doesn't answer. `/health` pings the database, so a database outage
    also triggers the alert. (Set up in UptimeRobot's dashboard, not in this repo.)
9. **Frontend service: start `serve` with `-s`** (Settings → Deploy → Custom Start Command,
    `npx serve -s dist -l $PORT`). `serve` is pinned in `frontend/package.json`, and `npx` uses
    that copy instead of downloading the latest. The dashboard uses a router, so `/login`, `/app` and the rest
    only exist inside the app. `-s` makes `serve` answer every path with `index.html`. Without
    it, a refresh or a shared link on any page but `/` gets a 404. Check after any change:
    `curl -o /dev/null -w '%{http_code}' https://postiehooks.dev/login` must print `200`.
    (Set in Railway, not in this repo. See `docs/LANDING_PAGE.md` §2.)
10. **Delivery monitoring** (`docs/DELIVERY_MONITORING.md`). `/health` only proves the API and the
    database are up. This step covers the workers:
    - Every worker writes a heartbeat each minute. The watchdog inside the recovery scan emails
      `OPS_ALERT_EMAIL` when a worker goes quiet for 3 minutes or a delivery is stuck for 10, and
      again with "all clear" when it recovers.
    - On the **recovery scan** service set `OPS_ALERT_EMAIL` (your own address),
      `HEALTHCHECK_PING_URL`, and the same Resend variables the delivery worker has. Without
      `OPS_ALERT_EMAIL` the watchdog logs "monitoring disabled" and does nothing.
    - **healthchecks.io** (free): one check, period 1 minute, grace 5 minutes, email alerts on.
      Its ping URL is `HEALTHCHECK_PING_URL`. The watchdog pings it after every good check, so if
      all of Railway stops, healthchecks.io emails you within about 6 minutes.
    - Mark emails from `no-reply@postiehooks.dev` and healthchecks.io as not spam, and turn on mail
      notifications, so the phone buzzes.

## Backups

Railway's Hobby plan has no automatic Postgres backups. While the data is only test data this is
accepted. Once there are real customers, take a manual dump before any risky change (a migration
that drops or rewrites data, a plan change):

```bash
mkdir -p ~/postie-backups
docker run --rm postgres:18-alpine pg_dump "<Postgres public URL from Railway>" -Fc \
  > ~/postie-backups/postie-$(date +%F).dump
```

Use the Postgres service's **public** connection URL (the private one only works inside Railway).
The dump holds customers' data and endpoint signing secrets: keep it outside the repo. Restore with
`pg_restore --clean -d "<url>" <file>`. Moving to a paid plan gives daily backups instead.

The image tag must match the server's major version (Railway's Postgres is 18, see the service's
Settings → Source Image). An older client refuses with "server version mismatch".

**Tried once, 2026-12-07:** dumped the live database (77 KB), restored it into a throwaway
`postgres:18-alpine` container with `pg_restore --no-owner --no-privileges` (exit 0), and compared
the row count of every table. 11 of 12 tables matched exactly; `delivery_attempts` was 8 higher on
the live database because retries kept running between the dump and the count. The public URL is
the `DATABASE_PUBLIC_URL` variable of the Postgres service. Never paste it into a chat or a file in the repo.

## Current status

Deployed on Railway (API, 3 workers, frontend, Postgres) with CloudAMQP for the queue. Pushes to `main` deploy automatically.
