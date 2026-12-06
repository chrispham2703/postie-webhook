# Setup Page: a New Developer Can Finish With the Dashboard Alone — Design

> **Status:** Built, waiting for review (10 component tests, mutation-checked)
> **Branch (to create):** `feat/setup-clarity`
> **Related:** `LAUNCH_READINESS.md` T1-2, `ONBOARDING_UI.md`, `BACKLOG.md` (Setup page tests, "No UI to edit or disable an endpoint")

## 1. Problem

An AI playing a new developer (Minh) set Postie up on the live site (2026-12-03/04). The core path
worked, but he could not finish with the dashboard alone:

| # | What happened | Where in code (verified) |
|---|---|---|
| 1 | The sample curl says `"appId": "<your application id>"`, and no screen shows the id. He found it by reading the README and calling the API | `Setup.jsx` `ApiKeysSection` literal placeholder; `ApplicationsSection` lists only the name |
| 2 | His receiver's URL changed. The dashboard has no way to change or disable an endpoint: the row is plain text. He used the API (5 minutes, most of it searching) | `EndpointsSection` renders `<code>{ep.url}</code>` only |
| 3 | After "Add endpoint" the form disappears and a secret appears with no URL beside it, and the endpoint isn't in the list until "Done". It looks as if the secret came before the URL (Christopher misread it too) | `Setup.jsx` lines ~192-193 and `handleDone` reloads the list |
| 4 | Two "shown once" boxes (signing secret, API key) look identical and nothing says where each goes | both use `ShowOnce` |

**What's already there:** the dashboard's `PATCH /api/dashboard/endpoints/:id` exists (owner/admin
only, members get 403, the new URL is checked against internal addresses, tests in
`dashboardEndpoints.test.js`). **So this PR is frontend only.** What it does, checked in the worker:
changing the URL **keeps the signing secret**, and a delivery still waiting to retry **uses the
new URL** at its next attempt (the worker reloads the endpoint on every attempt). Disabling cancels
waiting deliveries for good.

**Done means (proposed):** a developer finishes setup from the dashboard without opening the README
or calling the API: they can see the application id, change or disable an endpoint, and know which
endpoint a secret belongs to and where each secret goes.

## 2. Options

**A. All four fixes, in the existing page.** Small changes in `Setup.jsx` and its CSS, plus the
missing component tests for the page (the BACKLOG item).
**B. Only 1 and 2** (the two that cost Minh the most). 3 and 4 later.
**C. Replace Setup with a step-by-step wizard** (one screen per step, next/back).

## 3. Recommendation

**A.** 3 and 4 are a few lines each in the same component, and 3 shares a cause with "the checklist
ticks late", so fixing it half-way would leave a confusing page. B saves little. C is a rewrite,
with more risk to the show-once screens, for a page that already works.

**Christopher's decision (2026-12-08):** option A, all four. The "why the others lose / what it
costs" sentences are still to be written by Christopher.

## 4. Design (if A)

1. **Application id:** shown in the application list as `name · app_…` with a Copy button. The
   sample curl is filled with the real id when there is exactly one application, and a dropdown
   or the first one's id otherwise (Q2).
2. **Edit / Disable on each endpoint:**
   - Edit opens the row inline: URL and event types, Save / Cancel. Calls the dashboard PATCH.
     Shown only to owner/admin (`writable`), like the other forms.
   - Disable asks first: "Waiting and retrying deliveries will be cancelled for good." Then PATCH
     `{ disabled: true }`. A disabled endpoint keeps showing "disabled".
   - Backend rejections (internal address 422) show next to the row.
   - A short hint after saving a new URL: "The signing secret stays the same."
3. **Secret box:** label becomes "Signing secret for `<url>`". The endpoint appears in the list and
   the checklist ticks at once (reload on create, not only on Done). The secret itself still
   clears only on Done.
4. **Explain the two secrets:** under the signing secret: "Put this in the place that receives
   webhooks, to check they came from Postie." Under the API key: "Your own server uses this to
   send events to Postie."

## 5. Data model

None. No backend change.

## 6. Failure modes

| What goes wrong | What the user sees | Prevention |
|---|---|---|
| Reload on create races with the secret on screen (a 401 reload would drop it) | Secret lost, and it can't be shown again | Keep the existing rule: nothing that can trigger a login redirect runs while the secret is on screen; test it |
| A member opens Setup | Sees Edit/Disable | Hidden unless `writable`; the backend 403 is the real guard; `onForbidden` already exists |
| Disable clicked by mistake | Pending deliveries cancelled for good | Confirmation text says so; no one-click path |
| New URL is an internal address | 422 | Show the server's message beside the row |
| Two applications | Wrong id in the curl | Id and name always shown together; curl follows the selected application |
| Page grows too long on a phone | Hard to use | Check at 375 px |

## 7. Test plan

**Automated (Vitest, `api.js` mocked), written together with the page tests the BACKLOG asks for:**
1. The application id is shown and the curl contains it (not the placeholder).
2. Edit -> Save sends `PATCH /api/dashboard/endpoints/<id>` with the new URL and updates the row.
3. Disable asks for confirmation; cancelling sends nothing; confirming sends `{ disabled: true }`.
4. A member sees no Edit or Disable.
5. After creating an endpoint the secret box names the URL, the list shows the endpoint, and the
   checklist is ticked before "Done".
6. Both "shown once" boxes carry their explanation line.
7. A 422 on edit shows the server's message and keeps the old URL on screen.

**Mutation checks (by hand):** remove the `writable` condition around Edit -> test 4 red. Send the
PATCH without the confirmation -> test 3 red.

**Manual:** dev server, light and dark, desktop and 375 px, as owner and as a member (a member can
be created in the database). Then ask QA to repeat Minh's run with a fresh account.

## 8. Questions before build

- **Q1:** A. Answered.
- **Q2:** Christopher asked for a plainer explanation. A user can create several applications
  (usually one per product). The sample curl needs the id of one of them. **Agent's decision,
  Christopher can veto:** with one application its id is filled in; with several, a dropdown above
  the curl picks which one and the curl follows it.
- **Q3:** yes, write the BACKLOG's Setup component tests in this PR. Answered. Delete that item
  from `BACKLOG.md` in the same PR.
