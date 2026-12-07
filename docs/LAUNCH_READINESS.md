# Launch Readiness: everything found, in one place

> **Status:** Living checklist. Started 2026-12-07. Tick an item in the PR that fixes it, and delete
> it from `BACKLOG.md` in the same PR if it is listed there too.
> **Sources:** `BACKLOG.md`, the QA report (`chris-coaching-plan/postie-launch/QA_2026-12-07_landing-n8n.md`),
> the AI user test (Minh, 2026-12-03/04), the launch brief F1-F5, `N8N_AI_WORKFLOW_PROMPT.md`, and a
> code check done while writing this file (marked **verified**).

**Goal:** a few developers Christopher knows use Postie for real. Not a demo, not a beta.

**One idea to keep in mind:** Postie only delivers a signed webhook to a URL. The receiver (n8n,
Zapier, the user's own server) is the user's own. n8n is one example receiver, not part of Postie.

---

## 0. Where things stand

| Done and live | What |
|---|---|
| #79-#80 | Router; retry ladder fixed (7 attempts over ~31 h) |
| #81-#82 | README domain; landing page, logo, link previews, explainer video |
| #83-#84 | One colour set for every page; tab icon cache fix |
| #85 | Use cases, Why Postie, FAQ |
| #86-#87 | MIT licence; QA copy fixes (QA-1, QA-4, link text of QA-2) |
| #88 | Alert email from `no-reply@postiehooks.dev`, once per endpoint per hour, also when the breaker opens (real send checked) |
| #89 | Setup page: app id, Edit/Disable endpoint, secret box names its URL, 10 component tests |
| #90 | FAQ "Is it open source?" |

Backup dumped and restored once on 2026-12-07 (T1-5). Still open: T1-3 receiver docs + Quickstart,
section 3 (n8n AI workflow), QA rerun with a fresh account, then one friend.

---

## 1. Before the first friend uses it (Tier 1)

### T1-1. Alert email reaches the customer  *(blocker)*
**Status 2026-12-07: DONE and live (#88).** Real send checked: 12 clicks on a failing endpoint gave
one email from `no-reply@postiehooks.dev`, in the inbox, link to the dashboard.
- **Problem (verified):** `src/utils/email.js` sends from `onboarding@resend.dev`, Resend's test
  sender. It only delivers to the Resend account owner. Everyone else gets nothing, and the worker
  only logs the error, so a failed webhook stays silent.
- **Fix:** Christopher adds `postiehooks.dev` in Resend and the DNS records it shows; code sends
  from e.g. `alerts@postiehooks.dev`.
- **Same file, fix together:** at most one alert per endpoint per time window (200 failed deliveries
  must not send 200 emails; Resend free tier caps daily sends); escape app name and URL in the
  HTML; consider an earlier alert when the circuit breaker opens (today: only after ~31 h).
- **Done when:** a test account whose email is NOT the Resend account's email receives the alert.
  Needs a second real email address. Design: [`ALERT_EMAIL.md`](./ALERT_EMAIL.md).

### T1-2. Setup page: a new developer can finish with the dashboard alone
All four from the AI user test, where Minh needed README + API calls to finish.
- **appId is not shown anywhere** (verified: the curl on the Setup page needs it). Show it next to
  the app name with a Copy button and fill it into the sample curl.
- **No way to edit or disable an endpoint** (verified: `PATCH /api/endpoints/:id` exists, the
  dashboard has no button; the endpoint id is not shown either). Add Edit (url, event types) and
  Disable, with the confirmation that waiting deliveries are cancelled for good.
- **Secret box does not say which endpoint it belongs to** (verified: `Setup.jsx` hides the form and
  shows the box, and the list only reloads on Done). Show "Signing secret for `<url>`", add the
  endpoint to the list at once, tick the checklist at once.
- **API key vs signing secret** look identical. One line each: the signing secret goes into the
  receiver; the API key is what your own server uses to send events.
- **Good news (verified):** `PATCH /api/dashboard/endpoints/:id` already exists (owner/admin only,
  tested), so this is frontend only. Design: [`SETUP_PAGE_CLARITY.md`](./SETUP_PAGE_CLARITY.md).
- **Done when:** a stranger sets up Postie from the dashboard without opening the README.

### T1-3. Receiver docs and Quickstart (F3)
**Status 2026-12-08:** `docs/QUICKSTART.md` written and linked from the landing; generic n8n notes
in `VERIFYING_WEBHOOKS.md`; README sentence fixed. Run end to end on the live site. Still open:
the friend test, and an n8n export with its own steps (section 3).
- **The README says** the verification page has "code to paste into an n8n Code node"
  (verified false: `VERIFYING_WEBHOOKS.md` only has an Express example). Fix the README or add the
  n8n section.
- **Not documented anywhere:** the delivered body is exactly `payload` (`JSON.stringify(event.payload)`),
  so `message` or any field sits at the top level; the event type is only in the
  `X-Postie-Event-Type` header; n8n needs Raw Body on, and `crypto` allowed on self-hosted
  (`NODE_FUNCTION_ALLOW_BUILTIN=crypto`).
- **QA-3, with a correction:** n8n's Webhook node answers 200 before the workflow runs by default,
  so a failing workflow shows as "delivered" and is never retried. QA suggested "When Last Node
  Finishes", but the prompt file is right: with a human approval step the wait can last hours and
  Postie gives up after 5 s. Advise **a Respond to Webhook node right after the signature check**
  (200 valid, 401 invalid). State the trade-off: after that point, a failure inside the workflow
  (Telegram down) is not retried by Postie. Say what "delivered" means: **the receiver answered 2xx**.
- **Quickstart page:** sign up -> app -> endpoint -> API key -> curl -> verify the signature. First
  receiver to try: `webhook.site`, so nobody has to build anything. State plainly: a quick tunnel
  is for trying on your own machine only; real use needs a receiver with a fixed address that
  stays on.
- **Sender side:** if Postie's own API is down when the booking site posts, the post fails. The 31 h
  retries only cover Postie to the receiver. Advise a retry on the sender with the same `messageId`
  (Postie then returns the original event instead of making a duplicate).
- **Answered (verified in code):** changing an endpoint's URL keeps its signing secret (PATCH has no
  secret field), and a delivery still waiting to retry uses the new URL at its next attempt (the
  worker reloads the endpoint on every attempt). Write both into the docs; it is also the reason an
  Edit button can rescue deliveries that are still inside the 31 h window.
- **Done when:** the F3 test passes: a friend follows only the page, in silence, and gets a delivered
  webhook. Write down every place they stop.

### T1-4. LICENSE and the FAQ answer  *(done)*
- MIT, decided 2026-12-07. After it is merged, add the FAQ "Is it open source?" back (there is a
  test that currently forbids the words, update it in the same PR).

### T1-5. Backup tried once  *(done 2026-12-07, see `DEPLOY.md` Backups)*
- `DEPLOY.md` has the `pg_dump` routine (verified). It has **not been run and restored once**; the
  F4 brief asks for exactly that. Run it, restore into a scratch database, confirm the row counts.
  Then say so in `DEPLOY.md`.

---

## 2. Before strangers (Tier 2)

- **Privacy page, contact address, footer links** (verified: the landing has no contact or privacy).
- **A way to delete a user's data.** Nothing is deleted automatically and there is no "delete my
  account" (BACKLOG). Until it exists, the FAQ stays without "What data do you store?". The full
  list to publish later: name, email, hashed password, endpoints and their signing secrets, every
  event payload, each delivery attempt with the first 1000 characters of the response.
- **Password change** (verified: no such route in `src/routes`). Reset by email can wait (BACKLOG).
- **Email verification on signup:** none today (found by the user test). Decide with the email work.
- **Resend / replay a failed delivery:** none (verified: no route). After ~31 h a delivery is
  `failed_permanent`; if the receiver was wrong for a day, those events cannot be sent again. Not in
  BACKLOG yet, add it.
- **Rotate an endpoint's signing secret** (BACKLOG). Lost secret = new endpoint.
- **Show the response body** of each attempt in the dashboard (stored, not shown).
- Minor, found in the user test: checklist ticks late (same cause as T1-2 secret box); Postie
  should say how long "free" lasts or what limits exist besides 100/min per IP.

## 3. The coach's deliverable: n8n workflow with AI and approval

From `N8N_AI_WORKFLOW_PROMPT.md`. Rules: **plan gate** (node-by-node plan, 2 LLM options with cost
per 1,000 bookings, 2 "customer channel" options; Christopher picks and writes why), **build gate**
(Christopher builds in n8n, we check each step), **check gate** (evidence table, tests T1-T5 run by
Christopher on live Postie). Postie backend does not change; Railway/n8n Cloud out of scope; n8n
stays on the laptop with a quick tunnel for demos only, written down as a known limit.
- **QA-2 rest:** export the real workflow to `examples/n8n-receiver.json` with no tokens or chat ids;
  README and docs name the nodes it actually uses. Christopher has two workflows: "booking alert"
  (Crypto + If, inactive) and "booking alert copy" (Code node, active). The README describes the
  second one.
- Diagram showing where the LLM and the human approval sit; real cost and hours saved in
  `AI_FOR_BUSINESS.md` and `AI_CASE_STUDY.md`.
- The explainer video still shows the old purple envelope logo.

---

## 4. Decisions made (do not reopen without a reason)

| Decision | Why |
|---|---|
| n8n is an example receiver, users build their own workflow | Postie's job is delivery; the receiver is the user's |
| Quick tunnel = demo on own machine only | No uptime promise, new URL each start, exposes the whole n8n |
| No Railway / n8n Cloud for now | Friends use their own receiver or `webhook.site`; out of scope in the prompt |
| MIT licence | Goal is adoption; Christopher stays the copyright holder |
| No "Beta" or "side project" wording | The aim is real use. Do not promise uptime either; say what Postie does |
| No FAQ on data or "open source" yet | Both would be untrue today (no deletion, no LICENSE until merged) |
| Colours: one set in `index.css`, existing names | Taste, keep it simple |
| Setup page first, only `appId` + edit/disable if time is short | Biggest pain per line of code |

## 5. Housekeeping

- **Open tunnels (security):** three `cloudflared` processes still point at n8n on port 5679, each
  exposing the whole n8n, not only the webhook path. Stop them when not testing.
  `pkill -f "cloudflared tunnel"`, and `pkill -f "http.server 5797"` for the old test server.
- **Test data on production:** account `minh.test.20261203@example.com`, org "Lan Nail Salon", one
  app and one endpoint. Its generated password sits in the scratchpad file `minh-test/pw.tmp`:
  delete that file. Decide whether to remove the account (no delete feature, so by SQL).
- **Railway, Christopher to confirm (cannot be checked from here):** the worker runs #80 or later;
  the frontend service auto-deploys from `main` (otherwise "Deploy Latest Commit" after every merge).
- **Stale docs after the colour and beta changes:** `LANDING_PAGE.md` still mentions the Beta badge
  (lines ~189, 320) and the purple dashboard (~313); the Status lines of `UNIFIED_COLORS.md` and
  `LANDING_FAQ_USECASES.md` say "waiting for review".
- **Local git:** 58 local branches and 3 stashes (one is the QA copy changes, needed). Delete merged
  branches only with approval.
- **Linter warnings:** three unused `err` catch parameters (`Login.jsx`, `EventDetail.jsx`,
  `EventList.jsx`). Harmless, fix when touching those files.
- **`block-secrets.sh`** blocks harmless commands (words like "secret", CDP `Page.enable`). Worth an
  `AI_WORKFLOW.md` entry (already in BACKLOG, AI harness).

## 6. Order of work

1. Commit and merge `feat/license`; then the QA copy PR (pop the stash).
2. **T1-1 alert email**: Christopher starts the Resend domain and DNS now, in parallel with the rest.
3. **T1-2 Setup page**: brief -> `/plan-feature` -> design doc -> build.
4. **T1-3 receiver docs + Quickstart**, with the n8n section written after the workflow in section 3
   exists, so the docs describe a real export.
5. **T1-5 backup run once**; **T1-4 FAQ "open source"**.
6. Section 3 (n8n AI workflow) can run in parallel with 3-4 because Christopher builds it by hand.
7. Ask QA to run the whole path again with a fresh account: sign up, set up, send, break the
   receiver, get the alert, fix the endpoint in the dashboard.
8. Invite one friend. Sit silent, write down where they stop. Then Tier 2.
