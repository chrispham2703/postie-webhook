# Backlog

Known gaps that were found and deliberately deferred. Before starting work in an area, check
here first. When an item is done, delete it in the same PR.

## Product

- **Pause an endpoint.** Disabling is final: queued and retrying deliveries become `cancelled` and
  are never sent, even after re-enabling. A separate "pause" would hold deliveries and send them on
  resume (e.g. during a customer's maintenance window). Would need its own status or flag, and the
  worker to reschedule instead of cancel.

- **Events that arrive while an endpoint is disabled can still reach it after re-enabling.** Fan-out
  skips disabled endpoints, so those events get no delivery for it. But `recoveryScan` re-runs
  `createDeliveries` for events still `received` and 5-8 minutes old. If the endpoint is re-enabled
  inside that window, the scan creates a `pending` delivery and sends it. At odds with "disabling is
  final". Existed before the cancel change.

- **No way to delete a user's data.** Nothing is deleted automatically and there's no "delete my
  account". Until there is, the landing FAQ leaves out "What data do you store?" (see
  `docs/LANDING_FAQ_USECASES.md` §9 Q3). F4: deletion on request + Privacy page, then add the
  question back.

## Alert emails

Found 2026-12-03 reading `src/utils/email.js` and the `failed_permanent` branch of
`deliveryWorker.js`. Fix the first one before inviting real users.

- **Customers never get the alert.** It's sent from `onboarding@resend.dev`, Resend's test
  sender, which only delivers to the Resend account's own email. Every other owner gets nothing:
  Resend returns an error and the worker only logs it. It looked fine because it was only ever
  tested with that one email. Fix: verify `postiehooks.dev` in Resend (DNS records) and send from
  e.g. `alerts@postiehooks.dev`. Then test with an account whose email isn't the Resend one.
- **One email per failed delivery.** An endpoint that dies with 200 deliveries in flight sends
  the owner 200 emails, and Resend's free tier caps emails per day. Fix: at most one alert per
  endpoint per time window (e.g. store `lastAlertAt` on `Endpoint`).
- **App name and URL go into the email HTML unescaped.** Low risk (it's the org's own data, sent
  to its own owner), but escape them when touching this file.
- **The alert comes late.** It's sent only at `failed_permanent`, about 31 hours after the first
  failure once the retry ladder fix lands. An earlier alert (e.g. when the circuit breaker
  opens) would tell the customer while there's still time to fix the receiver.

## Delivery

- **API publishes without confirms.** A publish just before the API's connection dies can vanish
  silently. The event stays `received` and `recoveryScan` sends it 5-8 min late. Fix: publisher
  confirms in `src/config/rabbitmq.js`. See `docs/WORKER_RECONNECT.md` §5 F6.
- **`attemptCount` is read before the claim.** A worker that reads a delivery, stalls, then
  claims it after someone else's retry came due records the same attempt number again, so one
  rung of the backoff ladder repeats. Fix: claim with `UPDATE ... RETURNING "attemptCount"`, or
  re-read after claiming.
- **The claim uses the app's clock, not the DB's.** If the retryPoller host runs ahead of the
  worker host, a delivery the poller thinks is due gets skipped and waits for the next tick. Only
  late, never lost. Fix: compare with Postgres `now()` in the claim.

## Frontend

- **The Setup page has no component tests yet.** `frontend/src/Setup.jsx` shipped for a demo with
  only a manual smoke test. `ShowOnce` is covered (7 tests); the page's test list is in
  `docs/ONBOARDING_UI.md` §6 (landing rule, checklist states, prerequisites, member read-only,
  403 fallback, double-submit, 422 messages). Write these next, together.

From `docs/ONBOARDING_UI.md` §7:

- **No end-to-end tests.** Frontend tests are Vitest + Testing Library with `api.js` mocked. A
  Playwright run against the real stack would prove the full path (real 403s, show-once).
- **No UI to edit or disable an endpoint.** The PATCH exists. The Disable button needs a
  confirmation explaining that queued and retrying deliveries are cancelled for good.
- **No UI to delete an API key.** The DELETE exists.
- **No way to invite members.** Members can only be added directly in the database, which also
  makes testing the read-only views by hand awkward.
- **`vite` 8.2.2 has 3 high-severity `npm audit` advisories** (dev server: cross-origin script
  execution via custom middleware, files outside `server.fs.allow` served, plus `launch-editor`
  issues on Windows). Dev-server only, not in the built site. `npm audit fix` bumps it; do it in its
  own PR and re-run `npm run build` + `npm test`.
- **The UI reads the role from the unverified JWT payload.** Fine for showing or hiding buttons
  (the server enforces writes), but it shares the stale-role gap below. A `GET /api/auth/me` that
  re-checks the DB would fix both.

## Security / auth

- **No way to rotate an endpoint's signing secret.** The `whsec_` secret is shown once on create
  and never again. If it's lost or leaked, the only fix is registering a new endpoint and disabling
  the old one. Idea: an owner/admin rotate route that returns the new secret once.
- **The worker buffers the whole response body** to keep 1000 chars, so a huge response uses a
  lot of memory. `maxContentLength` alone would make axios throw on a big `200` and resend a
  successful delivery. Fix: stream the body and stop after 1000 chars. See
  `docs/SSRF_ENDPOINT_URLS.md` §3 "Not in scope".

- **Stale JWT role, removed user keeps access (up to 7 days).** `userAuth` trusts `orgId` and
  `role` from the token and never checks the DB. A demoted admin or a removed user keeps their old
  rights until the token expires (7d, `src/utils/jwt.js`). Fix idea: short access tokens (~15 min)
  plus a refresh token that re-checks the DB on refresh.
- **Auth rate limit counts successful logins.** `authLimiter` (`src/routes/auth.js`) is 10 requests
  per 15 min per IP, shared by signup and login. An office behind one IP can lock itself out.
  Options: `skipSuccessfulRequests: true`, or key by email + IP.

## Validation / API

- **`?limit=-5` isn't clamped.** `parsePagination` passes a negative limit through, so Prisma gets
  `take: -4` and the page comes back wrong. Clamp to at least 1. Found in review of
  `docs/SMALL_SECURITY_FIXES.md`.
- **`messageId` is optional** (product decision). Making it required would break existing
  customers' servers; documented instead.

## AI harness

- **`block-secrets.sh` only guards Bash.** Agents can still read or write files with Read / Write /
  Edit, and have done so once to get past a block. Its `.en` and `_KEY` patterns also block
  harmless commands (`.encode`, `VALID_KEY`). Worth an `AI_WORKFLOW.md` entry.

## Tests / tooling

- **Intermittent 404 on dashboard tests, first run only.** Seen twice, neither reproduced: the empty
  `?appId=` test in `dashboardEndpoints.test.js` and "lists events for the caller org" in
  `dashboardEvents.test.js` each got 404 on the first run after the test file was edited, then
  passed on every rerun. Cause unknown.

- **`deliveryWorker.test.js` depends on `httpbin.org`** (24 calls to `httpbin.org/status/500`).
  When httpbin is slow or down, a test fails at random: seen 2026-12-03 (1 of 54 failed, then
  passed twice on rerun). Fix: a local HTTP server that returns 500, like the one the SSRF
  tests already start.
- **No `test:migrate` script.** `postie_test` needs `prisma migrate deploy` by hand after every new
  migration, or tests fail against the old schema (happened on the messageId change).
- **`tests/auth.test.js` is at 9 of the 10 requests** the auth rate limit allows. A second new auth
  test will start failing with 429.
- **Tests mount routers with their own `buildApp()`,** not `src/app.js`, so a missing mount in
  `app.js` isn't caught.
- **An `afterAll` that throws midway** leaves the Prisma connection open.
- **No test guards `proxy: false` in the worker's `axios.post`.** Removing it lets an `HTTP_PROXY`
  variable route deliveries around the SSRF check, and every test still passes. Test idea: set
  `HTTP_PROXY` to a local server and assert it gets no request.
- **Two `retryPoller` tests fail if `postie_test` has any stale due delivery.** `pollOnce()` isn't
  scoped, and the tests assert `publish` was never called at all. A leftover `pending` row from
  2026-11-09 broke both. Fix: assert `not.toHaveBeenCalledWith(<the test's own delivery id>)`.
