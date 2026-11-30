# Sign a timestamp with every webhook (replay protection) — Design

> **Status:** Accepted, built (2026-11-30)
> **Related:** [ARCHITECTURE.md](./ARCHITECTURE.md) (Problem 5: HMAC signing, Problem 6: duplicates), [AI_CASE_STUDY.md](./AI_CASE_STUDY.md) (the n8n flow), `src/utils/signature.js`, `src/workers/deliveryWorker.js`

---

## 1. Problem

Today the worker sends:

```
X-Postie-Signature: sha256=<HMAC(secret, body)>
```

The signature covers only the body. A webhook sent today and the same bytes sent again next year
carry the **same valid signature**. Anyone who captures one real request once (a proxy log, a
leaked request dump, a compromised hop) can send it to the customer's server again, any number of
times, at any time. The customer's check passes, and "order #123 paid" is processed again.

Postie never sees this: the replay goes from the attacker straight to the customer's server. So
the fix has two halves: Postie signs the send time, and the customer's check rejects old ones.

**Not the same as duplicates.** Postie itself sends some events more than once (at-least-once
retries). Those are new sends with a fresh time, and the customer dedupes them by
`X-Postie-Event-Id`, as today.

**Done means** (from the brief, written from the customer's side):

1. Someone captures a webhook and sends it to the customer's server more than 5 minutes later →
   a check written from Postie's instructions **rejects it**, with the reason "timestamp too old".
2. Postie sends a normal webhook → the customer sees the send time in the signature header, and
   the signature checks out.
3. The n8n flow (the only receiver today) is switched to the new format at the same time as the
   deploy. The new header carries a version (`v1=`), so a later change to how Postie signs can be
   rolled out without breaking anyone.

---

## 2. Options considered

### Option A: Send a timestamp header, but don't sign it

Add `X-Postie-Timestamp: <t>` next to the existing signature.

- ✅ Smallest change. Old checks keep working.
- ❌ **Doesn't stop anything.** The attacker replays the body and the old signature with a fresh
  `X-Postie-Timestamp`. The signature still matches, because `t` isn't in it.

### Option B: Sign the time, one header, Stripe style

```
X-Postie-Signature: t=1732950000,v1=<hex HMAC(secret, "<t>.<body>")>
```

The customer reads `t`, rejects it if it's more than 5 minutes off, then recomputes the HMAC over
`t + "." + body` and compares it with `v1`.

- ✅ Changing `t` breaks the signature, and signing again needs the secret.
- ✅ The version is in the header. Later, `v2=` can be sent next to `v1=` while customers move
  over, and several `v1=` entries can be sent during a secret rotation.
- ✅ Familiar: anyone who has verified a Stripe webhook knows this shape.
- ❌ Breaks every existing check at deploy. Today that's only the n8n flow.

### Option C: Sign the time in separate headers, "Standard Webhooks" style

```
X-Postie-Timestamp: 1732950000
X-Postie-Signature: v1,<base64 HMAC(secret, "<event id>.<t>.<body>")>
```

- ✅ Same protection as B. There are ready-made verify libraries for this spec, in several
  languages.
- ❌ To use those libraries the header names would have to be `webhook-id` / `webhook-timestamp`
  / `webhook-signature`. With `X-Postie-*` names that benefit is gone, and it's just B spread over
  more headers.

### Option D: Keep the old header, add a signed new one

As B, but keep sending `sha256=...` in a second header for a while.

- ✅ Nobody breaks at deploy.
- ❌ While the old header is sent, any receiver still checking it can be replayed. Postie has no
  outside customers yet, so this pays for a migration nobody needs. (Christopher's call in chat.)

---

## 3. Chosen approach: Option B

**Christopher:** I chose B because the signature locks both the time and the body, so changing
the time breaks the signature. A loses because the time sits outside the signature and can be
changed freely. C protects the same way as B but spreads it over more headers, and can't use the
ready-made libraries because the header names don't match the standard. D keeps sending the old
signature, so any receiver still checking the old way can be replayed. The cost of B: my n8n flow
breaks at deploy, and its verify node has to be updated at the same time.

### Pieces

1. **`src/utils/signature.js`**
   - `sign({ body, eventId, secret, timestamp })` returns the header value `t=<timestamp>,v1=<hex>`. The HMAC
     input is `` `${timestamp}.${eventId}.${body}` `` (see §7 decision 1 for why the event id).
     `body` is the **exact string** that is sent, not the object.
   - `verify({ header, body, eventId, secret, now, toleranceSec = 300 })`, the reference check.
     Named arguments, because four strings in a row are easy to pass in the wrong order.
     Returns `{ ok: true }` or `{ ok: false, reason }`, where `reason` is one of:
     - `malformed header`
     - `timestamp too old`
     - `timestamp too far in the future`
     - `signature mismatch`
     It accepts if **any** `v1=` entry matches, compares with `crypto.timingSafeEqual`, and
     rejects in both directions of time (a clock 5 minutes ahead is as wrong as 5 behind).
     Postie doesn't call it itself: it's what the tests prove the format with, and what the
     customer docs copy.
2. **Worker** (`deliveryWorker.js`):
   - `JSON.stringify(event.payload)` **once**, sign that string, and post that same string
     (`transformRequest: [(data) => data]` so axios sends it untouched). Today
     the worker signs `JSON.stringify(payload)` and lets axios stringify again. Those happen to
     match, but a receiver verifies the bytes it got, so sign the bytes that are sent.
   - `t` is taken **per attempt**, right before sending. A retry 24 hours later gets a fresh `t`
     and passes the customer's 5-minute check. Signing the event's creation time would make
     every retry after 5 minutes fail.
3. **Customer docs** (`docs/VERIFYING_WEBHOOKS.md`, new, short): the header format, the 4 steps,
   a copy-paste Node function, and the two classic mistakes (verifying re-serialized JSON instead
   of the raw body, and comparing with `===`). The fuller docs are Tier 2 item 12.
4. **Update** README line 51 and ARCHITECTURE Problem 5 to the new header.

### Not in scope

- Rotating an endpoint's secret (BACKLOG). The format already allows several `v1=` entries for it.
- Changing the receiver-side n8n flow in this repo: it lives in n8n. It's a manual rollout step
  (§5 F1).

---

## 4. Data model changes

None. The timestamp is made at send time and isn't stored. `DeliveryAttempt.createdAt` already
records when each attempt happened.

---

## 5. Failure modes

| # | What happens | Result | Who notices |
|---|---|---|---|
| F1 | Deploy goes out before the n8n flow is updated | n8n's old check fails on every webhook, and they're dropped. If n8n answers 2xx anyway, Postie marks them delivered | Christopher. Rollout: update the n8n node and deploy in the same few minutes, then send a test event |
| F2 | Attacker replays a captured webhook after 5 minutes | Rejected: `timestamp too old` | The customer's check |
| F3 | Attacker replays it with `t` changed to now | Rejected: `signature mismatch` | The customer's check |
| F4 | Attacker replays it within 5 minutes | Signature is valid. The customer's `X-Postie-Event-Id` dedupe drops it, and because the event id is signed, changing the id breaks the signature (§7 decision 1) | The customer's dedupe |
| F5 | A retry is sent hours after the event | New `t` per attempt, passes | Nobody |
| F6 | The customer's server clock is off by more than 5 minutes | Every webhook is rejected | Customer. Docs say to run NTP |
| F7 | The customer parses the JSON and re-serializes it before verifying | Key order or spacing can change, so `signature mismatch` | Customer. Docs say: verify the raw body |
| F8 | A slow send: the request reaches the customer close to 5s after `t` | Well inside 5 minutes (worker timeout is 5s) | Nobody |
| F9 | Header has spaces or extra fields (`t=..., v1=...`, a future `v2=`) | `verify` trims and ignores unknown keys | Nobody |
| F10 | A capture from before the deploy (old format) is replayed | The new check rejects it as `malformed header` | The customer's check |

---

## 6. Test plan

Write the tests first and show them failing, then fix.

### Unit (`tests/signature.test.js`, rewritten, no DB)

With a fixed `now`, `t`, body, event id and secret:

- `sign` gives `t=<t>,v1=<64 hex>`, and `v1` equals an HMAC computed by hand over
  `<t>.<event id>.<body>`. A different secret, body, `t` or event id each give a different `v1`.
- `verify`:
  - fresh, untouched → ok
  - `t` 301s in the past → `timestamp too old`; 299s → ok
  - `t` 301s in the future → `timestamp too far in the future`
  - `t` changed in the header → `signature mismatch`
  - body changed by one character → `signature mismatch`
  - a different event id → `signature mismatch`
  - wrong secret → `signature mismatch`
  - missing `t`, missing `v1`, empty header, an old `sha256=...` header → `malformed header`
  - two `v1=` entries where only the second matches → ok
  - spaces after commas, an unknown `v2=` → still ok

### Worker (`tests/deliveryWorker.test.js`, real DB, local HTTP server with the flag on)

- The local server records the raw body and headers. `verify(header, rawBody, eventId, secret)`
  is ok, `t` is within a few seconds of now, and `X-Postie-Event-Id` is the event's id.
- **Replay** (Done means 1): take the captured request, call `verify` with `now` 6 minutes
  later → `timestamp too old`.
- **Retry gets a fresh `t`**: a delivery whose event was created 1 hour ago is signed with a `t`
  near now, not the event's creation time.

### Manual, after deploy

1. Update the n8n verify node to the new format (same `verify` logic).
2. Send a test event → it reaches Telegram.
3. Replay that request by hand with `curl` 6 minutes later → n8n drops it.

---

## 7. Decisions

1. **The event id is signed too** (Christopher). Without it, an attacker replaying within the 5
   minutes can change `X-Postie-Event-Id` to a new value, slip past the customer's dedupe, and the
   signature still matches. The signed text is `<t>.<event id>.<body>`. Stripe doesn't need this
   because its event id is inside the body; Postie's body is the customer's own payload.
2. **Tolerance is 5 minutes** (Christopher), the same as Stripe. Shorter would reject customers
   whose clocks are slightly off.
3. **A short `docs/VERIFYING_WEBHOOKS.md` ships with this change** (Christopher). Done means 1 is
   "a check written from Postie's instructions", so the instructions have to exist. The fuller
   customer docs stay Tier 2 item 12.
