# Block endpoint URLs that point at internal addresses (SSRF) — Design

> **Status:** Accepted, built (2026-11-30)
> **Related:** [BACKLOG.md](./BACKLOG.md) (Security / auth → SSRF), [WORKER_RECONNECT.md](./WORKER_RECONNECT.md), `src/validators/endpointValidators.js`, `src/workers/deliveryWorker.js`

---

## 1. Problem

Anyone with an API key, or any owner/admin on the dashboard, can register an endpoint URL. The
delivery worker then POSTs to it from inside Railway and stores up to 1000 chars of the response
in `DeliveryAttempt.responseBody`, which the dashboard shows. So an attacker can point an endpoint
at addresses only Postie can reach, and read what comes back:

- `http://169.254.169.254/...`: the cloud metadata address, where many providers serve machine
  credentials.
- `http://localhost:3000`, `http://127.0.0.1:...`: Postie's own processes.
- `*.railway.internal` (IPv6 `fd12::/16`), `10.x`, `192.168.x`: other services on the private
  network, such as Postgres and RabbitMQ.

Today the only check is `isURL()` (`endpointValidators.js:7`, `:14`). Tried against the installed
`validator`:

| URL | `isURL()` | Where it really goes |
|---|---|---|
| `http://169.254.169.254/latest` | ✅ passes | metadata |
| `http://127.0.0.1` | ✅ passes | loopback |
| `http://[::1]/` | ✅ passes | loopback |
| `http://127.0.0.1.nip.io` | ✅ passes | a public DNS name that resolves to 127.0.0.1 |
| `ftp://example.com` | ✅ passes | not even HTTP |
| `http://localhost:3000` | ❌ rejected, but only as "must be a valid URL" | loopback |

Checking only when the endpoint is created isn't enough either:

- **DNS can change.** `evil.com` resolves to a public IP when it's created, then to
  `169.254.169.254` before the next delivery ("DNS rebinding").
- **Redirects.** axios follows redirects by default. `evil.com` answers
  `302 Location: http://169.254.169.254/`, and the worker follows.

**Done means** (from the brief):

1. Creating an endpoint with `http://169.254.169.254/...` or `http://localhost:3000` → **422 with
   a clear reason**, and no endpoint is created.
2. Creating an endpoint with a normal public `https://...` URL → **201**, and webhooks are
   delivered as before.
3. An endpoint that points at an internal address *after* creation (DNS changed, or the server
   redirects) → the worker **does not send** to it, and the dashboard shows that attempt as
   **failed**.

---

## 2. Options considered

### Option A: Check at create/update only

Parse the URL, resolve the host, and reject private addresses in the validator. The worker is
unchanged.

- ✅ Small. Covers Done means 1 and 2.
- ❌ **Fails Done means 3.** DNS rebinding and redirects both get past it. That is the
  well-known way around a create-time-only check.

### Option B: Check at create, and resolve again just before sending

As in A, plus `await dns.lookup(host)` in the worker right before `axios.post`, skipping the send if
the result is private.

- ✅ Catches a DNS record that has been switched for a while.
- ❌ **Our lookup and axios's lookup are two separate DNS queries.** An attacker's DNS with TTL 0
  can answer "public" to the first and "private" to the second. The check passes, and the
  connection still goes inside (time-of-check vs time-of-use).
- ❌ Redirects still need a separate fix.

### Option C: Check at create, and check the actual connection at send time

As in A for creating and updating. In the worker, give axios its own `http.Agent` / `https.Agent`
with a custom `lookup` function. Node calls it to turn the host into the IP **the socket connects
to**. It resolves, rejects the connection if any returned address is private, and otherwise hands
that same address to the socket. Also `maxRedirects: 0` and `proxy: false`.

- ✅ **The address we check is the address we connect to.** There's no second lookup to race, so
  rebinding fails.
- ✅ Redirects aren't followed. A `302` is recorded like any other non-2xx: a failed attempt that
  gets retried. Stripe also doesn't follow redirects for webhooks.
- ✅ No new dependency: Node's built-in `net.BlockList` holds the ranges.
- ❌ More code than A or B, roughly 60 lines plus tests, and the range list has to be right.
- ❌ Customers whose endpoint relies on a redirect (for example `http://` → `https://`) now fail
  until they register the final URL.

### Option D: Option C, using a library

Same design as C, but use an npm package that ships the filtering agent
(e.g. `request-filtering-agent`).

- ✅ Less of our own code, and the range list is maintained by someone else.
- ❌ A new dependency on the network path of every delivery, and you learn less from it.
- ❌ We would still write the create-time check and the redirect setting ourselves.

### Option E: An egress proxy

Run all worker traffic through a filtering proxy (e.g. Smokescreen).

- ✅ The strongest version, enforced outside the app.
- ❌ An extra service to run on Railway. Too much for Postie's size.

---

## 3. Chosen approach: Option C

**Christopher:** I chose C because it checks the exact address the worker is about to connect to,
and building it myself teaches me more. A only checks the address at registration, with no
guarantee the worker goes there later. B checks twice, but the first lookup's answer isn't
guaranteed to match the second. D is the same design, but with a library I learn less. E costs
money for an extra service. The cost of C: customers whose endpoint relies on a redirect see
failed deliveries until they update the endpoint to the final URL.

### Pieces

1. **`src/utils/safeUrl.js`** (new), with one rule used in two places:
   - `isBlockedAddress(ip)`: true if the IP is in a blocked range (list below). IPv4-mapped IPv6
     (`::ffff:127.0.0.1`) is checked as the IPv4 inside it.
   - `checkEndpointUrl(url)`: for the validator.
     1. Parse with `new URL()`, the same WHATWG parser axios uses. It already turns
        `http://2130706433` and `http://0x7f.1` into `127.0.0.1`.
     2. Require `http:` or `https:`.
     3. Resolve the host with `dns.lookup(host, { all: true })`.
     4. Reject if **any** address is blocked.
   - `safeLookup`: the `lookup` function for the worker's agents. Resolves the same way, calls
     back with an error if any address is blocked, otherwise with the address(es).
2. **Validators** (`endpointValidators.js:7`, `:14`): replace `.isURL()` with
   `.custom(checkEndpointUrl)`. The 422s get clear messages:
   - `url must be an http or https URL`
   - `url must not point to a private or internal address`
   - `url host could not be resolved`
   - Both `/api/endpoints` and `/api/dashboard/endpoints` share these rules, so both are covered.
3. **Worker** (`deliveryWorker.js`, `axios.post`): add `httpAgent` and `httpsAgent` built with
   `lookup: safeLookup`, plus `maxRedirects: 0` and `proxy: false` (so an `HTTP_PROXY` variable
   can't route around the agent).

   **Found while building:** Node never calls the agent's `lookup` when the host is already an
   IP (`http://127.0.0.1`), since there's nothing to resolve. So the worker also runs
   `checkIpLiteral(url)` right before `axios.post`. That isn't a second lookup that could race:
   an IP in the URL can't change. Node 20+ also calls `lookup` with `all: true`
   (`autoSelectFamily`), so `safeLookup` handles both forms.

   A blocked connection ends up in the existing `catch`. `safeLookup`'s error carries its own
   code (`ERR_BLOCKED_ADDRESS`) so the worker can tell it apart from DNS simply being down. It's
   recorded as a failed attempt with `statusCode 0` and `responseBody` `blocked: <host> resolves
   to a private address`, and the delivery goes **straight to `failed_permanent`**, with no retry.
   The owner gets the usual failure email. Any other network error (DNS down, refused, timeout)
   keeps the normal retry ladder.

### Blocked ranges

- **IPv4:**
  - `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10` (carrier NAT), `127.0.0.0/8`, `169.254.0.0/16`,
    `172.16.0.0/12`
  - `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`
  - `224.0.0.0/4` (multicast), `240.0.0.0/4` (reserved, includes `255.255.255.255`)
- **IPv6:**
  - `::/128`, `::1/128`, `fc00::/7` (unique local, which includes Railway's `fd12::/16`),
    `fe80::/10`, `ff00::/8`
  - IPv4-mapped `::ffff:0:0/96`: checked by the IPv4 rules above
  - NAT64 `64:ff9b::/96` and local-use `64:ff9b:1::/48`: treated as blocked
  - IPv4-compatible `::/96` and IPv4-translated `::ffff:0:0:0/96`: blocked (from review)

### Local dev and tests

Local receivers live on `127.0.0.1`, and one existing worker test (the trickle test) uses
one. `ALLOW_PRIVATE_ENDPOINT_URLS=true` turns both checks off. It is never set on Railway. The
worker and API log a warning at startup when it's on. `NODE_ENV` can't be used as the guard
because the Dockerfile doesn't set it.

### Not in scope

- **Capping response size** (`maxContentLength`, in the same BACKLOG item). A cap makes axios
  throw on a `200` with a huge body, which would turn a successful delivery into a retry and
  resend it. Doing it properly means streaming and keeping only the first 1000 chars, which is its
  own change.
- Restricting ports.

---

## 4. Data model changes

None. Endpoints that already have an internal URL in the database aren't migrated or touched.
The send-time check blocks them from the first delivery after deploy, and they show up as failed
attempts.

---

## 5. Failure modes

| # | What happens | Result | Who notices |
|---|---|---|---|
| F1 | Attacker registers `http://169.254.169.254/...` | 422 `must not point to a private or internal address`, no row | Attacker |
| F2 | Attacker registers `http://127.0.0.1.nip.io` (public name, private IP) | DNS resolves to 127.0.0.1 → 422 | Attacker |
| F3 | DNS for a registered endpoint is switched to an internal IP | `safeLookup` rejects the connection. Attempt `0 / blocked: ...`, delivery `failed_permanent` at once, no retry | Owner: the failed attempt and the failure email |
| F4 | DNS answers public at create, private at send (TTL 0) | Same as F3. The only lookup that matters is the one the socket uses | Same as F3 |
| F5 | Endpoint answers `302` to an internal URL | Not followed. Attempt recorded with status `302`, counted as a failure | Owner |
| F6 | A legitimate customer's endpoint relies on a redirect | Now fails with `301/302` attempts | Customer has to register the final URL. **Behaviour change**, worth a line in customer docs |
| F7 | A host resolves to both a public and a private address | Rejected. "Any address blocked" beats "pick a public one", which could be raced | Customer with odd DNS, rare |
| F8 | DNS is temporarily down when someone creates an endpoint | 422 `url host could not be resolved`. They try again | User creating it |
| F9 | DNS is down at send time | The lookup fails, the attempt fails, the normal retry handles it, as today | Nobody, it retries |
| F10 | `ALLOW_PRIVATE_ENDPOINT_URLS` set on Railway by mistake | Both checks are off | Startup warning in the logs. Keep it out of `DEPLOY.md`'s env list |
| F11 | An existing prod endpoint already has an internal URL | Its next delivery is blocked and goes to `failed_permanent`. The endpoint isn't deleted or disabled | Owner, by the failure email |
| F13 | DNS points at a private IP only briefly (a mistake, not an attack) | That delivery is lost for good, since blocked attempts don't retry | Owner, by the failure email. There's no replay yet (Tier 2, item 9) |
| F14 | Someone with an API key probes names like `postgres.railway.internal` at create time | "could not be resolved" vs "private or internal address" tells them which internal names exist. They still can't reach them | Accepted. One shared message would leave customers who mistype a domain with a confusing error |
| F15 | A customer's server creates an endpoint without a scheme (`example.com/hook`) | Was 201 (`isURL()` didn't require one), now 422 `url must be an http or https URL`. The worker could never deliver to it anyway | Customer. **Behaviour change**, worth a line in customer docs next to F6 |
| F12 | A range is missing from the list | That range stays reachable | Table-driven unit tests list every range, so a missing one is a visible diff |

---

## 6. Test plan

Following our usual order: write the tests first and show them failing, then fix.

### Unit (`tests/safeUrl.test.js`, new, no DB or network)

1. `isBlockedAddress`, table-driven:
   - one address inside every blocked range → true
   - edges just outside → false: `172.15.255.255`, `172.32.0.0`, `100.63.255.255`
   - public addresses → false: `93.184.216.34`, `2606:4700::1111`
   - `::ffff:127.0.0.1` → true, `::ffff:8.8.8.8` → false
2. `checkEndpointUrl`, with an injected resolver so it doesn't touch the network:
   - `ftp://...` is rejected as not http(s)
   - `http://2130706433` is rejected (the parser turns it into 127.0.0.1)
   - a host whose resolver returns `[public, private]` is rejected
   - a resolver error → "could not be resolved"
3. `safeLookup`, with an injected resolver:
   - public → calls back with that address
   - private → calls back with an error
   - **rebinding:** resolver returns public on the first call and private on the second → the
     second call errors

### Routes (`tests/endpoints.test.js`, `tests/dashboardEndpoints.test.js`, real DB)

Done means 1:
- `POST` with `http://169.254.169.254/latest/meta-data` → 422 with that message, and **no
  endpoint row** with that URL exists afterwards
- `POST` with `http://localhost:3000` → 422 with the private-address message, not the old
  generic one
- `PATCH` `url` to `http://127.0.0.1` → 422, and the stored URL is unchanged

Done means 2: `POST` with `https://httpbin.org/post` → 201. That one is already covered.

### Worker (`tests/deliveryWorker.test.js`, real DB, local HTTP server)

Done means 3:
- An endpoint row with `http://127.0.0.1:<port>` (inserted directly, as if DNS changed after
  creation), flag off → the local server gets **no request**, the attempt is `statusCode 0` with
  `responseBody` starting `blocked:`, and the delivery is `failed_permanent` with no
  `nextAttemptAt`
- **Only blocked fails for good**: an endpoint whose host doesn't resolve (e.g.
  `http://nothing.invalid`) → the attempt fails and the delivery is still `pending` with a retry
  scheduled
- **Redirect not followed**, flag on so both local servers are reachable: server A answers `302`
  to server B → B gets no request, and the attempt is recorded as `302`, failed
- The existing trickle test turns the flag on

### Manual, after deploy (production)

1. `curl` `POST /api/endpoints` with `http://169.254.169.254/latest` → 422.
2. Same with `http://postie-webhook.railway.internal` → 422. It only resolves inside Railway, so
   this proves the private network is covered.
3. Create a `https://webhook.site/...` endpoint → 201, send a test event, and it arrives.

---

## 7. Decisions

1. **Blocked attempts fail for good straight away** (Christopher). No pointless retries against an
   internal address. Cost: a brief DNS mistake loses that delivery (F13).
2. **Redirects are never followed** (Christopher). Simpler, and matches Stripe. Cost: F6.
3. **Option C, our own code** (Christopher), not a library.
