# F2: FAQ, Use Cases and Why Postie on the Landing Page — Design

> **Status:** A chosen, built, waiting for review
> **Branch:** `feat/landing-faq-usecases`
> **Related:** [LANDING_PAGE.md](./LANDING_PAGE.md) (F1), launch brief `PRODUCT_BRIEF.md` §5 (FAQ copy)

## 1. Problem

**Brief (F2 from the launch plan, plus Christopher's addition):**

- **Problem:** Developers won't route real events through an unknown service unless their worries
  (lost events, security, cost, lock-in) are answered up front.
- **Where:** the landing component from F1 (`frontend/src/Landing.jsx`, `App.css`).
- **Done means:** The FAQ in PRODUCT_BRIEF §5 is on the landing page, every answer is true in the
  current code (checked each one), and questions open/close on click. The landing also has a
  Use cases section with the Postie → n8n example, and a Why Postie section.

## 2. Every claim, checked against the code (2026-12-03)

| Claim in the brief's FAQ | Code | Verdict |
|---|---|---|
| Free in beta, no card | No billing code. `Plan` / `Subscription` exist in the schema only | **True** |
| Retries for ~31 hours, circuit breaker pauses then tests | `backoff.js` (7 attempts, #80). `circuitBreakerService.js`: 5 failures within 60s → `pausedUntil` +5 min, one probe slot | **True** |
| A webhook can arrive twice; dedupe with `X-Postie-Event-Id` | `deliveryWorker.js:239` sends `X-Postie-Event-Id`, `X-Postie-Event-Type`, `X-Postie-Signature` | **True** |
| Verify with `X-Postie-Signature` and the endpoint secret, [Guide →] | `utils/signature.js`, guide in `docs/VERIFYING_WEBHOOKS.md` | **True**. Link to the GitHub file until F3's Quickstart page exists |
| Beta run by one developer, no uptime guarantee | Opinion, accurate | **True** |
| Data stored: email, endpoints, events, attempts *(verify + add retention)* | Also stored: name, password hash, the endpoint's signing secret, each event's full payload, the first 1000 chars of each response body. **No automatic deletion, no "delete my account".** | **Incomplete as written**. Corrected copy in §5.3 |
| "Is it open source? Yes" | **No `LICENSE` file.** `package.json` says ISC but the repo has no licence text. Public code without a licence is not open source | **False today**. The brief already says "only after F4 adds a LICENSE" |
| Svix / Hookdeck: Postie is "smaller, open source" | Same licence issue | **"Open source" false today.** Reword to "the code is public" |

Also true and useful for "Is it free?": `routes/events.js` limits event creation to 100 requests
per minute (per IP, the library's default key).

## 3. Options

### How questions open and close

**A. Native HTML `<details>` / `<summary>`.** The browser does the open/close.

- **+** No React state, no JavaScript. Keyboard (Enter/Space) and screen readers work for free.
- **+** Every answer is in the page text, so search engines and Ctrl+F find it.
- **−** Several can be open at once (fine for an FAQ).
- **−** The default triangle marker needs a little CSS to look on-brand.

**B. React accordion: `useState` + `<button aria-expanded>`, one open at a time.**

- **+** Full control over behaviour and animation.
- **−** More code and more ways to get accessibility wrong (`aria-controls`, focus, ids).
- **−** Closed answers are usually not rendered, so Ctrl+F can't find them.

**C. A separate `/faq` page.**

- **−** The brief says "on the landing page". A visitor with a worry leaves the page to find the
  answer. Can come later with F3's docs.

### Where the content lives

Same pattern as F1: plain arrays (`FAQ`, `USE_CASES`, `WHY`) at the top of `Landing.jsx`, each
answer checked against §2. No CMS, no markdown loader.

## 4. Recommendation (the agent's, for you to accept or reject)

**A.** The brief only asks for open/close on click, and `<details>` does exactly that with no code
to maintain and nothing hidden from search. B costs more code for a one-open-at-a-time behaviour
nobody asked for. C breaks the brief.

**Christopher's decision:**

> Chọn A. B thua vì tốn code, C sai brief, và FAQ nằm ở đâu thì không quá quan trọng.
> (Chose A. B loses because it costs code, C breaks the brief, and where the FAQ lives isn't very
> important.)
>
> Cost (from §3, not yet confirmed by Christopher): several answers can be open at once, and the
> default marker needs CSS.

## 5. Design (if A)

### 5.1 Page order

Hero → Explainer video → How it works → Features → **Use cases** → **Why Postie** → **FAQ** →
Footer. The section has `id="faq"` so it can be linked to; no nav link (Q4).

### 5.2 Use cases

The real example first, then two short generic ones that are true of any webhook sender.

1. **Approve bookings from Telegram (with n8n).** A booking event goes Postie → n8n (self-hosted)
   → a Code node checks `X-Postie-Signature` → the owner gets the booking on Telegram with
   Approve / Decline. A fake or tampered event is dropped. Shows the diagram
   `docs/postie-n8n-flow.png` (2645×1105, 146 KB, copied to `frontend/public/`), and links to the
   README's "Works with n8n" section for the verification code.
2. **Tell your other services an order was paid.** Your shop sends one `order.paid` event; Postie
   delivers it to accounting, the warehouse and email, each with its own retries.
3. **Keep receiving through your own downtime.** Deploying or restarting the receiver? Events wait
   on the retry ladder instead of being lost.

### 5.3 Why Postie

Three short points that aren't already in Features:

- **You can see every attempt.** Status code, how long it took, and when, for each try, in the
  dashboard (`EventDetail.jsx`; the response body is stored but not shown yet).
- **Honest limits.** A one-person beta with no SLA, said up front (links to the FAQ answer).
- **Every line is explained.** The design docs for each feature are in the repo, including the
  bugs found and how they were fixed.

### 5.4 FAQ copy (the brief's, with §2's corrections)

- **Is it free?** Yes, while Postie is in beta. No card needed. Up to 100 events a minute.
- **What if my endpoint is down?** Postie retries on the ladder above for about 31 hours. If an
  endpoint keeps failing, the circuit breaker pauses it, then tests it before sending again.
- **Can a webhook arrive twice?** Yes, rarely: delivery is at-least-once (a crash mid-send can
  repeat it). Use the `X-Postie-Event-Id` header to ignore duplicates.
- **How do I know a webhook really came from Postie?** Check the `X-Postie-Signature` header with
  your endpoint's secret. [Guide →] (GitHub `docs/VERIFYING_WEBHOOKS.md`)
- **Should I use it for production traffic?** Postie is a beta run by one developer, with no uptime
  guarantee. Great for side projects, prototypes and learning; for business-critical traffic, use
  a provider with an SLA.
- **What data do you store?** *Left out until F4* (Q3): Postie has no way to delete data yet, so
  the honest answer isn't a good one. F4 adds deletion on request and a Privacy page, then this
  question comes back with the full list from §2.
- **Why not Svix or Hookdeck?** *Removed* (Christopher: it undersold Postie).
- **Is it open source?** *Added 2026-12-07*: the MIT `LICENSE` is merged (#86), the repo is public (Q2).

### 5.5 Styling

Uses the shared colours from `index.css` (#83). Each `<details>` is a row with a bottom border;
the summary is bold `--text-h` with a `+` / `−` marker; answers in `--text`. Focus ring
`--accent-text`, like the rest of the page.

## 6. Data model changes

**None.** Frontend copy, one image, CSS.

## 7. Failure modes

| What goes wrong | What a visitor sees | Prevention |
|---|---|---|
| An answer stops being true after a code change (e.g. ladder, limit) | A promise Postie doesn't keep | §2 table lists the source file for each claim. Comment in `Landing.jsx` points here, as F1 did |
| "Open source" claimed with no licence | Someone reuses the code assuming they may, legally they may not | The question is left out until F4 (§5.4) |
| The privacy answer says less than what is stored | Trust lost the first time someone finds out | The question is left out until F4 can answer it fully (§5.4) |
| The n8n diagram is too wide on a phone | Tiny unreadable image | `max-width: 100%`, and it links to the full-size file. Checked at 375px |
| The "Guide →" link breaks when F3 moves the guide | 404 | It points to the GitHub file; F3 updates it |
| A collapsed answer can't be reached by keyboard | Keyboard users stuck | `<summary>` is focusable by default; test checks it's a real `<details>` |

## 8. Test plan

### Automated (Vitest, `App.test.jsx`)

1. Logged out at `/`: headings "Use cases", "Why Postie" and "Frequently asked questions" render.
2. Every FAQ question renders inside a `<details>`; clicking a question opens it (`open`
   attribute), clicking again closes it. *(If jsdom doesn't implement the toggle, assert the
   `<details>`/`<summary>` structure instead and check the click by hand.)*
3. The "open source" answer names the MIT licence and links the repo (the claim is true since #86).
4. An element with `id="faq"` exists.
5. All existing tests stay green.

**Mutation checks (by hand):** add "Yes, it's open source" to an answer → test 3 red. Change
`<details>` to `<div>` → test 2 red.

### Manual

- Light and dark mode, desktop and 375px: sections readable, diagram fits, FAQ opens and closes.
- Tab through the FAQ: each question gets a visible focus ring, Enter opens it.
- Read each answer once against §2.

## 8b. After review (Christopher, 2026-12-03)

Postie is for developers Christopher knows to use for real, not a demo, so the page doesn't call
it a beta or a side project:

- Removed: the nav "Beta" badge, "while Postie is in beta" in "Is it free?", "Should I use it for
  production traffic?", "Why not Svix or Hookdeck?", and the "Honest limits" card.
- Added "Nothing lost quietly" to Why Postie, and four practical questions, each checked in code:

| Question | Code |
|---|---|
| What does my endpoint need to return? (2xx within 5 s; timeout or redirect = failure) | `deliveryWorker.js`: `TIMEOUT_MS = 5000`, `maxRedirects: 0`, `ok = 200 <= status < 300` |
| What if Postie itself restarts? (saved first, recovery scan after ~5 min) | `routes/events.js` saves before `publish`; `recoveryScan.js` `STUCK_AFTER_MS = 5 min` |
| Can an endpoint get only some events? (`filterTypes`, empty = all) | `deliveryService.matchesEvent` |
| How do I stop sending to an endpoint? (PATCH `disabled: true`, waiting ones cancelled) | `routes/endpoints.js` PATCH, `deliveryService.cancelPendingDeliveries` |

None of these promise uptime: they say what Postie does, not how often it's up.

QA report 2026-12-07 (`chris-coaching-plan/postie-launch/QA_2026-12-07_landing-n8n.md`):
- QA-1 done: card 1 now reads "Your own n8n workflow: events to Slack, email or Telegram" and says
  the user builds the workflow.
- QA-4 done (copy option A): "Up to 100 events a minute from each IP address".
- QA-2 partly: the link now says "Verification code for n8n and other receivers" and points to
  `VERIFYING_WEBHOOKS.md`, because no workflow file exists yet. The real export, and the Code node
  vs Crypto + If question, move to the AI workflow task (R10).
- QA-3 (Respond setting warning) moves to the same task: the new workflow decides what to advise.

Use case 1 renamed from "Approve bookings from Telegram, with n8n" to "Turn any event into a
Slack, email or Telegram message", with booking as the example, so people outside bookings see
it fits them too. The user builds the n8n workflow (or their own receiver) themselves; Postie's
job ends at delivering a signed request.

## 9. Answers (Christopher, 2026-12-03)

- **Q1 — Use cases:** keep all three. Checked: `deliveryService.createDeliveries` gives each
  matching endpoint its own delivery (so one `order.paid` reaches every service, each with its
  own retries), and the retry ladder covers a receiver's downtime.
- **Q2 — "Is it open source?":** added once the MIT LICENSE merged (#86).
- **Q3 — Data question:** "what isn't OK shouldn't be said." The data question is left out until
  F4 adds deletion on request and a Privacy page. Not saying it is fine; saying something untrue
  isn't, so no answer may imply data gets deleted.
- **Q4 — Nav "FAQ" link:** not added. The nav stays as it is; the FAQ is reached by scrolling.
