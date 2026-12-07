# Quickstart and Receiver Docs: a Friend Can Follow Only the Page — Design

> **Status:** Built, waiting for review. Run on the live site 2026-12-08 (steps 1-6 and 8 pass).
> Found while running it: the delivered body keeps the payload's fields and values but **not its
> key order** (Postgres JSONB), so the docs say "verify the bytes you receive". The n8n notes in
> `VERIFYING_WEBHOOKS.md` were not run against a real n8n; the friend test is still to do.
> **Branch:** `feat/quickstart`
> **Related:** `LAUNCH_READINESS.md` T1-3, `VERIFYING_WEBHOOKS.md`, `README.md` ("Works with n8n")

## 1. Problem

A developer who lands on postiehooks.dev can sign up and use the Setup page (done in #89), but
nothing tells them the rest: what to put at the receiving end, what Postie actually sends, how to
check the signature, and what "delivered" means. Today they have to read the README or the code.
Checked in the repo:

| # | Gap | Where (verified) |
|---|---|---|
| 1 | No "first 10 minutes" page. The landing links to GitHub and to the verification guide only | `Landing.jsx` links; no quickstart file exists |
| 2 | The README says the verification page has "code to paste into an n8n Code node". It does not: `VERIFYING_WEBHOOKS.md` has an Express example only | `README.md` lines 87-88 vs the file |
| 3 | Not written anywhere: the delivered body is exactly the event's `payload`, so a field such as `message` sits at the top level; the event type is only in the `X-Postie-Event-Type` header | `deliveryWorker.js` ~line 238 |
| 4 | "Delivered" means the receiver answered **2xx** within 5 s. A receiver that answers 200 and then fails inside its own workflow is never retried by Postie | `deliveryWorker.js`; FAQ states the 2xx rule only |
| 5 | If Postie's own API is down when the sender posts, the post fails. The 31-hour retries only cover Postie to the receiver. Nothing tells the sender to retry with the same `messageId` | `routes/events.js` (`messageId` makes the retry safe) |
| 6 | Changing an endpoint's URL keeps its signing secret, and waiting retries go to the new URL. Not documented (the Setup page now says it in one line) | `PATCH` has no secret field; the worker reloads the endpoint per attempt |
| 7 | A quick tunnel (trycloudflare) is for trying on your own machine only. Nobody has said so to a newcomer | Minh's test, 2026-12-03/04 |

**Done means (customer's view):** a developer who has never seen Postie follows only one page, with
no help, and ends with a signed webhook delivered to a receiver they control, knowing how to verify
it and what to do when it fails. If they stop somewhere, we learn where (§7, manual test).

## 2. Options

**A. Markdown pages in the repo** (`docs/QUICKSTART.md`, plus fixes to `VERIFYING_WEBHOOKS.md` and
the README), linked from the landing and from the Setup page, rendered by GitHub like the existing
verification guide.
**B. A `/quickstart` page inside the React app** on postiehooks.dev (a route, styled code blocks
with copy buttons, tests).
**C. Both:** the markdown is the source and the site page renders it.

## 3. Recommendation

**A first.** The goal of the next step is to watch one friend follow the page and see where they
stop. A markdown page can be rewritten in a minute after that, and GitHub already gives code blocks
a copy button. B is nicer on the domain but adds a route, styling, tests and a deploy for words we
are about to change. C needs a build step to render markdown, for no gain yet. If the friend
test shows people bounce at the GitHub hop, B is a small follow-up with the text already settled.

**Christopher's decision (2026-12-08):** A. The next step is to watch a friend follow the page and
write down where they stop, so the text will change. A real website page would cost a route,
styling, tests and a deploy for words that are about to change. *(The cost of A, to be written by
Christopher: readers make a hop to GitHub.)*

## 4. Design (if A)

**New `docs/QUICKSTART.md`**, in the order a person does things, each step with the expected result
so they know they are on track:

1. **What you need:** an email address and a place to receive a webhook. For a first try, a
   throwaway receiver from `webhook.site` (it shows you a URL and every request sent to it). Say:
   it is public to anyone with the link, so use only test data.
2. **Sign up and set up in the dashboard** (Setup page: application, endpoint, signing secret,
   API key). Say what each of the two secrets is for. Expected: the checklist reads "Setup complete".
3. **Send an event** with `curl` (real field names: `appId`, `eventType`, `payload` as a non-empty
   object, optional `messageId`). Expected: HTTP 201 with an event id.
4. **See it arrive:** the request appears on the receiver within seconds, with the three headers.
   The Events page shows the delivery as `delivered`. Define delivered: the receiver answered 2xx.
5. **What Postie sends:** the body is exactly your `payload`; the headers; why a retry has a new
   `t` but the same event id (so receivers dedupe on `X-Postie-Event-Id`).
6. **Verify the signature:** short, then link to `VERIFYING_WEBHOOKS.md`. Plain reasons it matters.
7. **When something goes wrong:** the retry ladder (7 attempts, about 31 h), the circuit breaker,
   the alert email, fixing the URL in the dashboard (secret stays, waiting retries use the new URL),
   and what a receiver that answers 200 early costs (no retry from Postie).
8. **On your own sender:** retry `POST /api/events` with the same `messageId` if Postie is
   unreachable; Postie returns the original event instead of making a duplicate.
9. **Going further (one short paragraph):** a tunnel from your own laptop is for trying things out
   only: no uptime promise, a new address each start, it exposes whatever it points at. Real use
   needs a receiver with a fixed address that stays on.

**Changes to existing files:**
- `VERIFYING_WEBHOOKS.md`: add "the body is your payload" and a short n8n section (Raw Body on,
  `crypto` must be allowed on self-hosted n8n, a Respond to Webhook node right after the check:
  200 valid, 401 invalid, and the trade-off after that point). The n8n part uses only facts already
  verified; the exported workflow file is a later PR.
- `README.md`: fix the false "code to paste into an n8n Code node" sentence and link the Quickstart.
- `Landing.jsx`: one link "Quickstart →" next to the verification link, with a test (small, same
  pattern as the FAQ link tests). Not done if the answer to Q2 is "docs only".
- `frontend` Setup page: no change in this PR.

## 5. Data model

None. No backend change.

## 6. Failure modes

| What goes wrong | What the reader sees | Prevention |
|---|---|---|
| A command or field name in the page is wrong | The first copy-paste fails, trust gone | Run every command on the page against the live site, with a fresh account, before review (§7) |
| The verify snippet drifts from the real signing code | Valid webhooks rejected | A test that signs with `src/utils/signature.js` and verifies with the snippet from the doc |
| The page promises more than Postie does ("never lose an event") | Surprise later | Say what "delivered" means, name the limits (sender side, 200-then-fail) in plain words |
| `webhook.site` is down or changes | Step 1 fails | Name one alternative (any URL they control); the page does not depend on it for steps 2-3 |
| A reader pastes a real signing secret or API key into a public receiver | Leak | Receiver step uses test data only; say the signing secret goes to the code, not to the site |
| The page rots as the product changes | Silent wrong steps | Each fact on the page is checked against code in this PR; the friend test repeats it |

## 7. Test plan

**Automated:**
1. The Node snippet in `VERIFYING_WEBHOOKS.md` (or the function inside it) accepts a header made
   by `src/utils/signature.js`, rejects a changed body, a changed event id, a wrong secret and an
   old timestamp.
2. If Landing gets the link: the link exists and points at the Quickstart (Vitest).

**By hand (mine, before review):** run steps 1-6 on the live site with a new account and a
`webhook.site` URL, exactly as written, and paste the results into the PR.

**By a person (Christopher, after merge):** the F3 test in `LAUNCH_READINESS.md`: a friend follows
only the page, in silence, and gets a delivered webhook. Write down every place they stop.

**Mutation checks (by hand):** change the snippet's tolerance or remove the `t` check -> test 1 red.

## 8. Questions before build

- **Q1:** A. Answered.
- **Q2:** Yes, add the "Quickstart →" link to the landing page in this PR. Answered. It needs a
  frontend deploy after merge.
- **Q3:** Now. Answered: the generic n8n receiver notes go into `VERIFYING_WEBHOOKS.md` in this PR.
- **Q4:** Christopher asked for the agent's view: yes, `webhook.site` as the first receiver, with
  a warning to use test data only and a named alternative (any public URL you control).
