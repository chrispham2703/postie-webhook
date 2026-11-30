const crypto = require('crypto');

// HMAC signing per docs/SIGNATURE_TIMESTAMP.md. The send time and the event id
// are inside the signed text, so a captured request can't be replayed later
// or passed off as a different event.
//
//   X-Postie-Signature: t=<unix seconds>,v1=<hex HMAC(secret, "<t>.<event id>.<body>")>

const TOLERANCE_SEC = 5 * 60;

function hmac(secret, timestamp, eventId, body) {
    return crypto.createHmac('sha256', secret).update(`${timestamp}.${eventId}.${body}`).digest('hex');
}

// `body` is the exact string that goes on the wire.
function sign({ body, eventId, secret, timestamp }) {
    return `t=${timestamp},v1=${hmac(secret, timestamp, eventId, body)}`;
}

// The reference check for receivers; the customer docs copy it. Postie itself
// never calls it outside tests.
function verify({ header, body, eventId, secret, now = Math.floor(Date.now() / 1000), toleranceSec = TOLERANCE_SEC }) {
    let timestamp;
    const candidates = [];
    for (const part of String(header ?? '').split(',')) {
        const [key, value] = part.trim().split('=');
        if (key === 't') timestamp = value;
        else if (key === 'v1' && value) candidates.push(value);
    }
    if (!/^\d+$/.test(timestamp ?? '') || candidates.length === 0) {
        return { ok: false, reason: 'malformed header' };
    }

    const t = Number(timestamp);
    if (now - t > toleranceSec) return { ok: false, reason: 'timestamp too old' };
    if (t - now > toleranceSec) return { ok: false, reason: 'timestamp too far in the future' };

    const expected = Buffer.from(hmac(secret, t, eventId, body));
    const matches = candidates.some((candidate) => {
        const got = Buffer.from(candidate);
        // timingSafeEqual throws on different lengths.
        return got.length === expected.length && crypto.timingSafeEqual(got, expected);
    });
    return matches ? { ok: true } : { ok: false, reason: 'signature mismatch' };
}

module.exports = { sign, verify };
