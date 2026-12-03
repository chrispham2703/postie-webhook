# One Colour Set for All of Postie

> **Status:** Built, waiting for review
> **Branch:** `feat/unified-colors`

## Problem

The landing page uses the logo's orange and cream. Login, Register and the dashboard still use
Vite's white and purple, so Postie looks like two products.

**Done means:** every page (landing, login, register, dashboard) uses the same colours, in light
and dark mode, with no purple left.

## Options

- **A. Change the values of the existing variables in `index.css`, and point the landing page at
  them.** Small diff, one place to change a colour.
- **B. A new token system with new names on every screen** (`--page`, `--ink`, `--danger`...).
  Cleaner names, but touches most of `App.css` for no visible difference.
- **C. Install [taste-skill](https://github.com/leonxlnx/taste-skill).** Runs its own scripts
  automatically and wants to replace the layout, far more than a colour change.

**Chosen: A.** Christopher: colours are a matter of taste, so keep it simple and effective.

## What changed

- `index.css` `:root` holds the logo's colours under the existing names (`--bg` cream / navy,
  `--text-h` navy / cream, `--accent` orange, plus `--muted`, `--accent-text`, `--on-accent`,
  `--danger`, `--pre-bg`, `--pre-text`). Dark values follow the operating system, as before.
  Vite's purple and its leftover `#social` rule are gone.
- The landing page's private copy (`--l-*`) is deleted; it reads the same variables.
- Buttons: navy text on orange (5.57:1). White on orange would be 3.10:1.
- Links and focus rings use the darker `--accent-text` (bright orange is too light for text on
  cream).
- Two readability fixes found on the way: the form error was 3.18:1 in dark mode (now 7.55), and
  the "pending" badge was white on yellow at 1.97:1 (now darker amber, 4.87).

## Data model

None. CSS and one colour in `EventList.jsx`.

## Failure modes

| What goes wrong | Prevention |
|---|---|
| A hard-coded colour is missed, one element stays purple | `grep` for `aa3bff`, `c084fc`, `#fff`, `white` in `src/` |
| The landing page changes by accident | Screenshots, light and dark, compared with the live site |
| Text hard to read in one mode | Every new pair measured against WCAG AA (4.5:1) |

## Test plan

- Existing 26 frontend tests stay green, build passes.
- By hand, light and dark mode (macOS System Settings → Appearance): Landing, Login, Register,
  Setup, the show-once secret box, Events list, Event detail. No purple anywhere, buttons orange
  with navy text, Tab shows a visible focus ring.

## Not in this PR

Logo on Login/Register, a manual light/dark switch, and the dashboard's 18px base font size.
