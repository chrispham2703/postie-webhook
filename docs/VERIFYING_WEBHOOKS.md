# Verifying Postie webhooks

Every webhook Postie sends is signed with your endpoint's secret (`whsec_...`, shown once when you
create the endpoint). Check the signature before you trust a request: it proves the request came
from Postie, wasn't changed, and isn't an old request being sent again.

## The headers

```
X-Postie-Event-Id:   evt_...
X-Postie-Event-Type: order.shipped
X-Postie-Signature:  t=1732950000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd
```

- `t` is when this attempt was sent, in Unix seconds. A retry gets a new `t`.
- `v1` is a hex HMAC-SHA256, keyed with your secret, of this exact text:

  ```
  <t>.<X-Postie-Event-Id>.<raw request body>
  ```

## The check, in 4 steps

1. Split the header on `,` and read `t` and every `v1` (there can be more than one; ignore keys
   you don't know).
2. Reject the request if `t` is more than **5 minutes** from your clock, in either direction.
3. Compute the HMAC of `<t>.<event id>.<raw body>` with your secret.
4. Accept if it equals any `v1`, compared in constant time. Then dedupe on `X-Postie-Event-Id`:
   Postie can deliver the same event more than once.

## Node.js (Express)

```js
const crypto = require('crypto');
const express = require('express');

const SECRET = process.env.POSTIE_WEBHOOK_SECRET; // whsec_...

function verifyPostie(header, rawBody, eventId, secret, toleranceSec = 300) {
    let t;
    const sigs = [];
    for (const part of String(header ?? '').split(',')) {
        const [key, value] = part.trim().split('=');
        if (key === 't') t = value;
        else if (key === 'v1' && value) sigs.push(value);
    }
    if (!/^\d+$/.test(t ?? '') || sigs.length === 0) return false;
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(t)) > toleranceSec) return false;

    const expected = Buffer.from(
        crypto.createHmac('sha256', secret).update(`${t}.${eventId}.${rawBody}`).digest('hex')
    );
    return sigs.some((s) => {
        const got = Buffer.from(s);
        return got.length === expected.length && crypto.timingSafeEqual(got, expected);
    });
}

const app = express();

// express.raw, not express.json: the signature is over the bytes as sent.
app.post('/webhooks/postie', express.raw({ type: 'application/json' }), (req, res) => {
    const ok = verifyPostie(
        req.get('X-Postie-Signature'),
        req.body.toString('utf8'),
        req.get('X-Postie-Event-Id'),
        SECRET
    );
    if (!ok) return res.status(400).send('bad signature');

    const event = JSON.parse(req.body);
    // ...dedupe on req.get('X-Postie-Event-Id'), then handle the event
    res.sendStatus(200);
});
```

## Common mistakes

- **Verifying parsed-then-re-serialized JSON.** `JSON.stringify(JSON.parse(body))` can change
  spacing, key order or escapes, and the signature won't match. Use the raw body.
- **Comparing with `===`.** Use a constant-time compare (`crypto.timingSafeEqual`).
- **A wrong server clock.** A clock more than 5 minutes off rejects every webhook. Run NTP.
- **Skipping the time check.** Without it, anyone who captures one request can send it again
  later and the signature still matches.
