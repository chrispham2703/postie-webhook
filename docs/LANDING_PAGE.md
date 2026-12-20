# Landing Page — Design

> **Status:** Accepted (2026-12-03). PR (a) merged (#79). Retry fix merged (#80). PR (b) built
> **Brief:** F1 in `chris-coaching-plan/postie-launch/PRODUCT_BRIEF.md` (copy in its §5)
> **Related:** [ONBOARDING_UI.md](./ONBOARDING_UI.md) §3.1 (the earlier no-router decision this replaces), `DEPLOY.md` step 9 (SPA fallback)

---

## 1. Problem

A visitor who isn't logged in sees only a login form at `postiehooks.dev`, so they can't tell what
Postie is or why to sign up. The browser tab says "frontend" with Vite's lightning-bolt icon.

**Done means**

- A logged-out visitor at `/` sees the landing page (copy from brief §5).
- "Start free" opens Register. "Log in" still works.
- A logged-in user still goes straight to the dashboard.
- It reads well on a phone.
- The tab shows a Postie title, a Postie favicon and a meta description, not Vite's defaults.

## 2. What exists today (checked in code and on the live site, 2026-12-03)

- **Navigation is state, not URLs.** `App.jsx` holds `token`, `view` (`'login' | 'register'`),
  `page` (`'setup' | 'events'`) and `selectedEventId`. With no token it renders Login or Register.
  The URL is always `/`.
- **The token is read synchronously** from `localStorage` in the `useState` initializer, so the
  first render already knows if the user is logged in. There is no flash of the logged-out screen.
- **401 handling:** `api.js` clears the token and calls `window.location.reload()`. Today that
  reload lands on Login, because Login is what `/` shows when there's no token.
- **The live host has no SPA fallback.** `GET https://postiehooks.dev/` returns 200, but
  `/login` and `/app/setup` return **404**. Any option that gives screens their own URL must fix
  this on the Railway frontend service first, or a refresh on `/login` breaks.
  How that service serves `dist/` isn't in the repo (no Dockerfile or Caddyfile under
  `frontend/`), so it's set in Railway's settings.
  **Fixed 2026-12-03:** the start command now runs `serve -s`, and `/login`, `/app`,
  `/register` and unknown paths all return 200 with `index.html`. Documented in `DEPLOY.md` step 9.
- **`index.html`:** `<title>frontend</title>`, no meta description, `favicon.svg` is Vite's logo.
- **Unused Vite leftovers:** `src/assets/hero.png`, `react.svg`, `vite.svg` and `public/icons.svg`
  aren't referenced anywhere.
- **Styling:** `index.css` has color variables with a dark-mode variant. `App.css` has the auth
  and dashboard classes (`btn-primary`, `btn-secondary`, ...). No CSS framework.
- **Tests:** Vitest + Testing Library, `api.js` mocked (`EventList.test.jsx`, `ShowOnce.test.jsx`).
  There's no test for `App.jsx` yet.

### Copy claims checked against the code

Only the sections this PR ships (§3.4). FAQ claims are checked in F2.

| Claim on the page | True today? | Where |
|---|---|---|
| 7 attempts over ~31 hours (30s → 2m → 10m → 1h → 6h → 24h) | Yes, after `docs/RETRY_LADDER_ATTEMPTS.md` | `backoff.js`: `MAX_ATTEMPTS = LADDER_MS.length + 1`. Total ≈ 31h12m |
| HMAC-SHA256 signed, `X-Postie-Signature` with a timestamp | Yes | `src/utils/signature.js` |
| Circuit breaker: 5 failures in 60s, pause 5 min | Yes | `circuitBreakerService.js` lines 25, 34, 41 |
| Repeated `messageId` returns the original event | Yes | `src/routes/events.js` (P2002 → 200 with the existing event) |
| Blocks internal URLs (SSRF) | Yes | `docs/SSRF_ENDPOINT_URLS.md` |
| "Send test event" button, attempt timeline | Yes | `EventList.jsx`, `EventDetail.jsx` |
| curl to `https://api.postiehooks.dev/api/events` | Yes | README "Live" line |
| Demo video | Yes | The 2½-minute explainer, `frontend/public/postie-explainer.mp4`. The older 4-minute YouTube demo was dropped on 2026-12-21: out of date |

## 3. Options

Two decisions from the brief: how public pages and the dashboard live side by side (§3.1), and
where the dashboard lives after login (§3.2).

### 3.1 How to show a public landing page

**Option A: keep state switching.** Add `'landing'` as the default `view` when logged out.
"Log in" sets `view = 'login'`, "Start free" sets `view = 'register'`. The URL stays `/`.

- **+** Smallest change: one new `view` value and a new component. No new dependency.
- **+** No host change: the 404 on other paths doesn't matter because there are no other paths.
- **+** The 401 reload still lands somewhere sensible, though now on the landing page, not Login.
- **−** Back after clicking "Log in" leaves the site instead of going back to the landing page.
  On a marketing page, that's the first thing a visitor tries.
- **−** No link can point straight to Register or Login, so a dev.to post can only link to `/`.
- **−** F3 needs a public `/docs` page that the landing nav, the Setup page and the launch post
  link to. State switching can't give it a URL, so F3 would force a router anyway. This option
  builds something F3 will throw away.

**Option B: add `react-router-dom` for the public pages only.** Routes: `/` (landing), `/login`,
`/register`, `/app` (dashboard). Inside `/app`, the dashboard keeps its current state switching
(Setup / Events / EventDetail), so nothing in the show-once screens changes.

- **+** Real URLs: Back works, "Start free" is a link, the launch post can link to `/register`.
- **+** F3 adds `/docs` as one more route.
- **+** Meets the BACKLOG trigger for a router: "more than about four top-level pages, or
  something needs to link straight to a screen". With F3 there are five, and the launch post
  needs direct links.
- **+** The show-once risk from ONBOARDING_UI §3.1 (refreshing a secret screen) doesn't come
  back, because Setup still has no URL of its own.
- **−** New dependency, and `App.jsx` is restructured around routes.
- **−** Needs an SPA fallback on the Railway frontend service (today `/login` is a 404). That's
  a settings change outside the repo, and it must be done and checked before this PR is deployed.
- **−** Redirect rules to get right: logged-in at `/`, `/login`, `/register` → `/app`;
  logged-out at `/app` → `/login`.

**Option C: a separate static landing page.** A plain HTML/CSS page at `/`, and the React app
moved to `/app/` as a second Vite entry point.

- **+** The landing page loads with no JavaScript: fastest, and search engines see the text
  directly.
- **+** Landing copy can change without touching React.
- **−** Two entry points in the Vite build, and the styles split or get duplicated.
- **−** "Logged-in users go straight to the dashboard" needs a small script in the static page
  that reads `localStorage` and redirects, so logged-in users see a flash of the landing page.
- **−** "Start free → Register" needs a way into the React app's Register screen
  (`/app/?view=register`), so the app has to parse the URL anyway: half a router.
- **−** Still needs the host to serve `/app/` correctly. Today that's a 404.

### 3.2 Where the dashboard lives after login (only matters for B or C)

**Option 1: `/app`.**

- **+** Each URL means one thing. `/` is always the public page, so a logged-in user can still
  share or reread it, and visitor analytics (brief §6) can tell visitors from users.
- **+** The redirect rules are simple and easy to test.
- **−** Existing logged-in users who bookmarked `/` get one redirect. Harmless.

**Option 2: same URL (`/` shows the dashboard when logged in).**

- **+** No redirect for logged-in users.
- **−** `/` means two different pages depending on `localStorage`. That's harder to test, and
  harder to reason about when the 401 reload clears the token mid-session.
- **−** A logged-in user can never see the landing page without logging out.

## 4. Recommendation (the agent's, for you to accept or reject)

**B + `/app`.** A costs least today, but it fails the Back-button test on the page whose whole
job is to keep a visitor, and F3 would replace it a week later. C solves a speed problem Postie
doesn't have and brings back half a router anyway. B's real cost is the SPA fallback on Railway,
which is a one-time settings change and can be checked with one curl.

**Christopher's decision (3 sentences: what I chose / why the others lose / what it costs):**

> I chose B: the app will have more pages, so each page needs a real URL. A gives no URL, so the
> Back button leaves the site, and C has to read the URL anyway, so it ends up as half a router.
> The cost: a new library, a Railway change so other paths don't 404, and learning how a router
> works.
>
> Dashboard at `/app` (§3.2).

## 5. Design (if B + `/app` is chosen)

### 5.1 Routes and redirects

| URL | Logged out | Logged in |
|---|---|---|
| `/` | Landing | → `/app` |
| `/login` | Login | → `/app` |
| `/register` | Register | → `/app` |
| `/app` | → `/login` | Dashboard (today's screens, unchanged) |
| anything else | → `/` | → `/app` |

- Logged in = a token in `localStorage`, read the same way as today. The server still decides
  if it's valid: an expired token gets a 401 on the first dashboard call, `api.js` clears it and
  reloads, and `/app` with no token redirects to `/login`.
- After login or signup: go to `/app`. After logout: go to `/login` (same as today).
- Login's "Register" and Register's "Log in" toggles become links to `/register` and `/login`.
  Their `onToggle` props go away.
- Landing "Start free" (nav and hero) → `/register`. "Log in" → `/login`.

### 5.2 Files

| File | Change |
|---|---|
| `frontend/package.json` | add `react-router-dom`, and `serve` pinned (§10) |
| `frontend/src/main.jsx` | wrap `<App />` in `BrowserRouter` |
| `frontend/src/App.jsx` | routes + redirects. Dashboard state (`page`, `selectedEventId`) moves into a `Dashboard` component, logic unchanged |
| `frontend/src/Landing.jsx` | **new**: nav, hero, how it works, code block, features, footer |
| `frontend/src/Login.jsx`, `Register.jsx` | toggle buttons → links |
| `frontend/src/App.css` | `.landing-*` classes, reusing `btn-primary` / `btn-secondary` and the `index.css` variables (so dark mode works) |
| `frontend/index.html` | title, meta description |
| `frontend/public/favicon.svg` | replaced with Christopher's own logo (Q6) |
| `src/assets/hero.png`, `react.svg`, `vite.svg`, `public/icons.svg` | deleted, unused (Q5) |
| `frontend/src/App.test.jsx` | **new**, see §8 |
| Railway frontend service | SPA fallback (settings, not code) |
| `docs/BACKLOG.md` | delete the "No router" item |

### 5.3 What goes on the page in this PR

From brief §5: **Nav, Hero, How it works, Code block, Features, Footer.**
Not in this PR: **FAQ** (that's F2, and two of its answers aren't true yet).

Links that point at things that don't exist yet:

- **Nav "Docs":** F3 hasn't built `/docs`. Left out until F3 adds it (Q3).
- **Footer "Contact" and "Privacy":** F4. Leave them out for now.
- **"Beta" badge:** in the §5 nav copy, so it ships here (it's one `<span>`).

### 5.4 Phone layout

- One column under ~640px. Hero buttons stack full-width.
- The nav keeps "Log in" and "Start free" and hides "Docs" and "GitHub" (still in the footer).
- The curl block scrolls sideways inside its box instead of widening the page.
- Check at 375px wide (iPhone SE) in both light and dark mode.

### 5.5 Tab title, favicon, description

- `<title>Postie — webhooks that arrive</title>`
- `<meta name="description" content="Send an event once. Postie signs it, delivers it, retries for hours if the receiver is down, and shows you every attempt.">`
- `favicon.svg`: Christopher designs the logo (Q6). It must stay readable at 16px. PR (b) waits for the file.

`index.html` is shared by every route, so the same title and description show on `/app` too.
That's fine for now.

## 6. Data model changes

**None.** No backend, schema or API change. The frontend and API are already on their own
domains with CORS set up (F5), and this adds no new API calls.

## 7. Failure modes

| What goes wrong | What the user sees | Prevention |
|---|---|---|
| SPA fallback not set on Railway | Refresh on `/login` or `/app` → 404 page | Set it before merge. Check with `curl -o /dev/null -w '%{http_code}' https://postiehooks.dev/login` → `200` |
| Expired token in `localStorage` | `/` → `/app` → "Loading..." → 401 → reload → `/login`. One short flash | Acceptable. Decoding `exp` client-side would remove it (not in scope) |
| Redirect loop (e.g. `/app` and `/login` sending users back and forth) | Blank page, browser "too many redirects" | Each redirect depends only on "is there a token": one rule per route, covered by tests |
| A copy claim stops being true (e.g. the ladder is changed, Q1) | The page promises something the code doesn't do | §2 table names the source for each claim. Whoever changes that code updates the page in the same PR |
| Returning users expect a login form at `/` | One extra click on "Log in" | Accepted. Logged-in users skip the page entirely |
| Old Railway URL still in use somewhere | Still works (same build) | None needed |
| Router changes break the show-once screens | A lost secret | Setup and ShowOnce don't change. Existing `ShowOnce` tests must stay green |

## 8. Test plan

### Automated (`frontend/src/App.test.jsx`, Vitest + Testing Library, `api.js` mocked)

Each test renders `App` inside a `MemoryRouter` at a given URL.

1. Logged out at `/` → shows the hero headline, no password field.
2. Logged out, click "Start free" → shows the Register form ("Create your account").
3. Logged out, click "Log in" → shows the Login form. Submitting it (mocked 200) → dashboard.
4. Logged in at `/` → dashboard, landing headline not shown.
5. Logged in at `/login` and `/register` → dashboard.
6. Logged out at `/app` → Login form.
7. Unknown path logged out → landing. Logged in → dashboard.
8. Login's "Register" link and Register's "Log in" link go to each other.
9. Logout from the dashboard → Login form, token removed from `localStorage`.

Plus: `npm test` in `frontend/` all green, including the existing `EventList` and `ShowOnce` tests.

Each routing test also checks the URL (`useLocation().pathname`), not only the screen, so a
page that renders the right thing at the wrong URL fails.

**Mutation checks (by hand):**
- PR (a): make `/login` render `<Dashboard>` for a logged-in user instead of redirecting →
  "logged in at /login goes straight to the dashboard" goes red. (Removing the redirect on `/`
  does **not** go red in PR (a): `/` → `/login` → `/app` still ends on the dashboard. It will in
  PR (b), once `/` renders the landing page.)
- PR (a): remove `&& !isAuthCall` in `api.js` → "a 401 from login (wrong password) leaves the
  session alone" goes red.
- PR (b): point "Start free" at `/login` → test 2 goes red.

### Manual (on the deployed site, after the SPA fallback is set)

1. Private window → `postiehooks.dev` → landing page. Tab shows the Postie title and icon.
2. "Start free" → Register → create an account → dashboard at `/app`.
3. Browser Back from Register → landing page (not another site).
4. Refresh on `/login` and on `/app` → no 404.
5. Log out → Login. Log in → `/app`. Open `postiehooks.dev` again → straight to `/app`.
6. Phone (real one, or devtools at 375px): no sideways scroll on the page, curl block scrolls
   inside its box, buttons are easy to tap. Check light and dark mode.
7. View page source → meta description is there.

## 9. Open questions (answer each before build)

- **Q1 — Retry ladder.** The code stops after 6 attempts (~7h), so the 24h step is dead.
  README, `ARCHITECTURE.md` §5 and `CLAUDE.md` all say the ladder ends at 24h. The landing page
  The landing page must state what the code actually does.
  **Confirmed by experiment (2026-12-03):** a throwaway test ran `handleDelivery` against a
  failing endpoint. Attempt 5 failed → `pending`, next retry in 6.00h. Attempt 6 failed →
  `failed_permanent`, no retry. The 24h step is never scheduled.
  **Decision (Christopher):** fix the code, not the docs: `MAX_ATTEMPTS = LADDER_MS.length + 1`
  (7 attempts, ~31h), in its own PR with a boundary test. Once it ships, PR (b) uses
  "7 attempts over ~31 hours (30s → 2m → 10m → 1h → 6h → 24h)" in the spec line and features.
- **Q2 — PR scope.** ✅ Two PRs: (a) router + redirects + SPA fallback, with `/` still showing
  Login, then (b) the landing page, meta tags, favicon and asset cleanup.
- **Q3 — Nav "Docs".** ✅ Hidden until F3 adds `/docs`.
- **Q4 — Open Graph tags.** ✅ Add `og:title`, `og:description`, `og:url` and `og:image` in
  PR (b), so a shared link shows a card on LinkedIn and dev.to. `og:image` needs a 1200×630 PNG
  (SVG isn't supported), made from Christopher's logo.
- **Q5 — Unused Vite assets.** ✅ Delete them in PR (b).
- **Q6 — Favicon.** ✅ Christopher designs the logo himself. PR (b) needs the SVG before merge.

## 10. Added during review of PR (a) (2026-12-03)

Found by `code-reviewer`; Christopher chose to fix all of them in PR (a).

- **Tests check the URL.** Before, every test checked only the screen, so a logged-in user left
  on `/login` with the dashboard showing still passed.
- **Login, signup and logout use `navigate(..., { replace: true })`.** A plain `navigate` added a
  history entry, so after signing up Back took three presses (each one bounced back to `/app`)
  before leaving the site.
- **Wrong password no longer reloads the page** (bug from before the router). The `api.js`
  interceptor reloaded on every 401, including the 401 that `/api/auth/login` returns for a wrong
  password, so "Login failed" flashed and the form was wiped. It now skips `/api/auth/*` calls.
  Tests: `frontend/src/api.test.js`.
- **`serve` is pinned** (`14.2.8` in `frontend/package.json`). `npx serve` used to download the
  latest version on every start. `npx` uses the local copy first, so the Railway start command
  doesn't change.
- **Doc fixes:** `ONBOARDING_UI.md` §2 no longer says "no router". This doc's header and Q1
  cleaned up.
- **Checked, no change needed:** `react-router` 7 needs Node 20+. Vite 8 already needs
  Node 20.19+, and the Railway build works, so Railway's Node is new enough.

## 11. Built in PR (b) (2026-12-03)

What PR (b) added beyond §5, or did differently:

- **Brand colours on the landing page only.** Christopher's logo uses navy `#0F1B2D`, cream
  `#F5F3EE` and orange `#FF5A36`. The landing page uses them (scoped to `.landing` in
  `App.css`). Dark mode uses the logo's navy as the page colour, so the dark logo's own navy box
  blends in. The dashboard still has Vite's purple accent (BACKLOG).
- **Buttons use navy text on orange.** White on this orange fails contrast.
- **Extra icon files from Christopher's set:** `favicon-32.png` (browsers without SVG favicons)
  and `apple-touch-icon.png` (iPhone home screen), plus `theme-color`.
- **OG image** (`public/og-image.png`, 1200×630) made from the dark logo plus the headline and
  the "7 attempts over ~31 hours" line, rendered with headless Chrome. Regenerate it if the
  headline or the retry numbers change.
- **Nav:** logo, Beta badge, GitHub (hidden under 640px, still in the footer), Log in,
  Start free. No "Docs" until F3 (Q3).
- **Not on the page yet:** FAQ (F2), Contact and Privacy (F4).
- **Video:** Christopher swapped the brief's "Watch 4-min demo" (YouTube) for the 2½-minute
  animated explainer, embedded on the page (`#explainer`). GitHub only offers the file as a
  download, so it moved from `docs/media/` to `frontend/public/postie-explainer.mp4` (one copy in
  the repo) and the frontend serves it as `video/mp4`. Re-muxed with `+faststart` (no re-encode)
  so it starts before the whole file loads, `preload="none"` so it loads only on play.
  **Remade 2026-12-21** with the current logo and colours, the n8n approval example, monitoring and
  the 360+ test count (5.9 MB). Poster: the frame at 0:41. The README links straight to the file,
  because `/#explainer` sends anyone who is logged in to `/app`, where there is no video.
- **Checked at 375px** (inside a 375px iframe, because headless Chrome won't go narrower than
  500px): no sideways scroll, the curl block scrolls inside its box, nav fits on one line,
  light and dark. (Review found the phone hero styles only applied in dark mode; fixed, along
  with orange and muted text contrast on cream, per-scheme `theme-color`, and `html:has(.landing)`
  for the over-scroll colour.)

