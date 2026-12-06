# Alert Email That Reaches the Customer — Design

> **Status:** Built, waiting for review. A real send is still to be tried (needs the Resend domain)
> **Branch (to create):** `feat/alert-email`
> **Related:** `LAUNCH_READINESS.md` T1-1, `BACKLOG.md` "Alert emails"

## 1. Problem

When a delivery runs out of attempts (`failed_permanent`), the worker emails the org owner
(`deliveryWorker.js` ~line 310, `utils/email.js`). Three things are wrong (checked in code):

1. **Nobody but the Resend account owner gets it.** `from` is `onboarding@resend.dev`, Resend's
   test sender. Resend returns an error for every other recipient and the worker only logs it. The
   failure stays silent for the customer.
2. **One email per failed delivery.** An endpoint that dies with 200 deliveries in flight sends 200
   emails. Resend's free tier caps emails per day, so the real alerts can be crowded out.
3. **App name and URL go into the HTML unescaped.** Low risk (the org's own data, sent to its own
   owner), but one `<` in an app name breaks the mail.

Also, the alert arrives about 31 hours after the first failure (retry ladder). That one is a design
question, not a bug: see Q3.

**Done means (proposed, customer's view):** a developer whose endpoint stays down gets **one** email
at the moment a delivery is given up, from a Postie address, with the app name and URL readable.
They don't get 200.

## 2. Options

**A. Only change the sender** (verify `postiehooks.dev` in Resend, `from: alerts@postiehooks.dev`).
One line. Fixes 1. Leaves 2 (email storm) and 3.

**B. Sender + at most one alert per endpoint per window.** A is included, plus a column
`Endpoint.lastAlertAt`. The worker claims the right to send with one atomic update:
`UPDATE endpoints SET lastAlertAt = now WHERE id = ? AND (lastAlertAt IS NULL OR lastAlertAt < now - window)`;
only the worker whose update changed a row sends. Escape the HTML at the same time. Needs a
migration.

**C. A periodic digest** (a job that collects failures and sends one summary). Best email, most
moving parts: a fifth process or a new loop, and a new table.

## 3. Recommendation

**B.** A leaves a real problem (200 emails, likely hitting the daily cap on the day it matters most).
C solves more than the brief asks. B is one column and one query, and the atomic update means two
workers failing two deliveries at the same moment still send one email.

**Christopher's decision (2026-12-08):** option B. The "why the others lose / what it costs"
sentences are still to be written by Christopher (the agent's reasons are above).

## 4. Design (if B)

- **Sender:** `ALERT_FROM` env var, default `no-reply@postiehooks.dev` (Q2). Resend `from` must be on the
  verified domain; keep the env var so a staging key still works with a test sender.
- **Window:** 1 hour per endpoint (Q1). A second failure inside the window sends nothing; the
  dashboard still shows every failed delivery.
- **Claim before sending.** If Resend returns an error, release the claim (set `lastAlertAt` back)
  so the next failure tries again, otherwise one bad send would silence the endpoint for an hour.
  The error is still logged.
- **Never throw out of the alert path.** Today `resend.emails.send` is awaited inside the worker; a
  thrown network error would reject the handler. Wrap it so a failing email can't affect the
  delivery's own status.
- **Escape** `appName` and `endpointUrl` before they go into the HTML (a small helper, tested).
- **Alert when the breaker opens (Q3, same PR).** `recordFailure` in `circuitBreakerService.js`
  already knows the status before and after (`active` -> `paused`). It returns `{ opened: true }`
  only on that change, and the worker then sends an email: "5 deliveries failed within a minute,
  Postie paused this endpoint for 5 minutes and will retry". A failing probe leaves the status at
  `paused`, so it does not count as "opened". After a success the status is `active` again, so the
  next outage alerts again. Both kinds of email share the same per-endpoint window, so an outage
  sends at most one mail per hour. Two workers opening the breaker together still send one mail.
- **Subject** keeps the app name; the body links to the dashboard (`DASHBOARD_URL`, default
  `https://postiehooks.dev/app`). The dashboard has no filter in its URL, so the link is not
  filtered.

## 5. Data model

`Endpoint.lastAlertAt DateTime?` (nullable, no default). One migration. No backfill: null means
"never alerted". Existing rows are unaffected.

## 6. Failure modes

| What goes wrong | What happens | Prevention |
|---|---|---|
| Domain not verified yet | Resend rejects; no email | Do DNS first; the claim is released, error logged; the manual test (§7) catches it |
| Two workers fail two deliveries at once | One email, not two | The claim is one atomic update |
| Resend is down | No alert, delivery status unaffected | try/catch, claim released, logged |
| App name has `<script>` or `&` | Mail renders as text | Escape helper, unit test |
| Owner's email is wrong or missing | No alert (existing behaviour: `findOrgOwnerEmail` returns null) | Out of scope; signup has no email verification (Tier 2) |
| Endpoint disabled mid-send | No alert (existing check, "cancelled mid-send") | Keep the check above the claim |

## 7. Test plan

**Automated (Jest, real Postgres, email module replaced with `jest.isolateModules` + `jest.doMock`,
the pattern the existing worker tests use):**
1. First `failed_permanent` on an endpoint sends one email and sets `lastAlertAt`.
2. A second one inside the window sends none.
3. A second one after the window (set `lastAlertAt` back in the test) sends one.
4. The email module returns `{ error }` -> `lastAlertAt` is restored, no throw.
5. The email module throws -> no throw out of the worker path, delivery stays `failed_permanent`.
6. `escapeHtml('<b>&"')` and a body built from an app named `<b>x</b>` contains no raw tag.
7. Two deliveries failing together -> exactly one send (run them in `Promise.all`).

8. Breaker closed -> 5th failure in 60 s: one "paused" email. A 6th failure while paused (probe):
   no email. After `recordSuccess`, a new outage emails again.
9. A breaker email followed by `failed_permanent` inside the window: one email in total.

**Mutation checks (by hand):** remove the window condition -> test 2 red. Remove the try/catch ->
test 5 red. Remove escaping -> test 6 red.

**Manual (needs Christopher):** after DNS is verified, a test account whose email is NOT the Resend
account's email owns an endpoint pointing at a dead URL. Force `failed_permanent` and confirm the
mail arrives from `alerts@postiehooks.dev`, once.

## 8. Christopher's part

Resend dashboard -> Domains -> Add `postiehooks.dev` -> add the DNS records it shows (where the
domain is managed) -> wait for "Verified". Tell me when it is verified. Also a second email address
you can sign up with for the manual test.

## 9. Questions before build

- **Q1 — Window:** not answered. **Assumed 1 hour** per endpoint (one constant to change).
- **Q2 — Sender:** `no-reply@postiehooks.dev`. Answered.
- **Q3 — Earlier alert:** yes, when the breaker opens, in this PR. Answered.
- **Q4 — Reply-to:** yes, once F4 creates a contact address (not in this PR, no address yet).
  Answered.
