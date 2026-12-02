# Three small fixes before calling Postie done — Design

> **Status:** Accepted (2026-12-02)
> **Related:** [BACKLOG.md](./BACKLOG.md) (Validation / API, Security / auth)

---

## 1. Problem

Three small gaps from BACKLOG, fixed together because each is a few lines.

**A. A future dashboard write route could let members write.** `dashboardApplications.js` checks
the role on each route (`requireRole('owner', 'admin')` on POST). A new PATCH or DELETE that
forgets that line lets a read-only member change applications. `dashboardEndpoints.js` already
has a rule at the top of the router: every request that isn't a GET needs owner/admin.

**B. `?cursor=a&cursor=b` returns 500.** Express turns a repeated query parameter into an array.
`src/utils/pagination.js` passes it to Prisma as the cursor, Prisma rejects it, and the caller
gets a `500` instead of being told the request is wrong. Affects `GET /api/events` and
`GET /api/dashboard/events`.

**C. Disabling an endpoint is two separate writes.** PATCH `{ disabled: true }` (both
`endpoints.js` and `dashboardEndpoints.js`) saves the flag, then cancels pending deliveries as a
second write. If the second write fails, the customer gets a `500` but the endpoint is already
disabled, with its deliveries still `pending`. (The worker's own disabled check still stops them
being sent, so nothing is sent by mistake; the state is just half-done.)

Also: BACKLOG's "Check the live DB isn't seeded with the public test API key" is done. On
2026-12-02, `GET /api/applications` on production with the seed key returned `401`.

**Done means** (what a customer or dashboard user sees):

1. A member who sends any non-GET request to `/api/dashboard/applications` gets `403`, including
   to a route that doesn't exist yet.
2. `GET /api/events?cursor=a&cursor=b` gets `422 VALIDATION_FAILED`, not `500`.
3. Disabling an endpoint either fully happens (flag saved, pending deliveries cancelled) or not at
   all. A failure leaves the endpoint exactly as it was.

---

## 2. Options considered

### A (member writes)

- **A1: Copy the router-level rule from `dashboardEndpoints.js`.** One line at the top: non-GET
  needs owner/admin. A forgotten line on a new route can't open a hole.
- **A2: Keep per-route checks, add a test per route.** Tests only cover routes that exist; the
  next new route still depends on someone remembering.

### B (repeated cursor)

- **B1: Reject it with `422`.** Validate `cursor` as a single string on both event list routes,
  same error shape as other validation errors.
- **B2: Silently use the first value.** No error, but hides a caller bug and picks a page they
  may not have meant.

### C (disable)

- **C1: Both writes in one `prisma.$transaction`,** in a service function both routes call
  (`deliveryService`, since it spans Endpoint and Delivery). Either both commit or neither.
- **C2: Swap the order (cancel first, then disable).** Still two writes. If the second fails, the
  deliveries are cancelled but the endpoint is still active and keeps getting new events. Worse.

---

## 3. Chosen approach

**Christopher:**
- **A1**, because the check sits at the front door, so nobody has to remember it on each new
  route. A2 still depends on remembering.
- **B1**, because the caller learns their request is wrong and can fix it, instead of B2 quietly
  picking one cursor and giving them a page they didn't ask for.
- **C1**, because disabling either fully happens or doesn't happen at all. With two separate
  writes, the first can succeed and the second fail, leaving the endpoint disabled with its
  deliveries still pending and nobody told. Cost: the transaction holds the endpoint row while
  it runs, so it gets a 30s limit instead of Prisma's 5s default.

### Pieces

- **A1:** `dashboardApplications.js` gets the same router-level rule as `dashboardEndpoints.js`
  (non-GET needs owner/admin); the per-route `requireRole` on POST is dropped as redundant.
- **B1:** `parsePagination()` returns `{ error }` when `cursor` isn't a single string;
  `paginationError()` sends `422 VALIDATION_FAILED`. Used by both event list routes.
- **C1:** `deliveryService.updateEndpoint(id, data)` runs the update and, when `disabled: true`,
  `cancelPendingDeliveries(id, tx)` in one `prisma.$transaction`. Both PATCH routes call it.

### Not in scope

- The other BACKLOG items (stale JWT role, rate limit, secret rotation).

---

## 4. Data model changes

None.

---

## 5. Test plan

- A: `tests/dashboardApplications.test.js`: a member's `DELETE /:id` (no such route) gets `403`;
  owner/admin unaffected.
- B: `tests/events.test.js` and `tests/dashboardEvents.test.js`: `?cursor=a&cursor=b` gets `422`.
- C: `tests/deliveryService.test.js`: when the cancel step fails, the endpoint is still enabled
  and the delivery still `pending` (write fails → nothing changed). The existing PATCH tests in
  `endpoints.test.js` / `dashboardEndpoints.test.js` cover the routes calling it.
- Full `npm test` green. Mutation check: remove each fix, its test goes red.

---

## 6. Decisions

1. A: **A1** (router-level rule).
2. B: **B1** (`422`).
3. C: **C1** (one transaction).
