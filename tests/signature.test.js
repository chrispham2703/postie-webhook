const crypto = require('crypto');
const { sign, verify } = require('../src/utils/signature');

const secret = 'whsec_test';
const eventId = 'evt_123';
const body = JSON.stringify({ orderId: 123 });
const t = 1732950000;

function hmac(text, key = secret) {
    return crypto.createHmac('sha256', key).update(text).digest('hex');
}

describe('sign', () => {
    test('gives t=<t>,v1=<hex HMAC of "<t>.<event id>.<body>">', () => {
        const header = sign({ body, eventId, secret, timestamp: t });
        expect(header).toBe(`t=${t},v1=${hmac(`${t}.${eventId}.${body}`)}`);
        expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    });

    test.each([
        ['secret', { secret: 'whsec_other' }],
        ['body', { body: JSON.stringify({ orderId: 124 }) }],
        ['timestamp', { timestamp: t + 1 }],
        ['event id', { eventId: 'evt_124' }],
    ])('a different %s gives a different v1', (_label, change) => {
        const base = sign({ body, eventId, secret, timestamp: t });
        const changed = sign({ body, eventId, secret, timestamp: t, ...change });
        expect(changed.split('v1=')[1]).not.toBe(base.split('v1=')[1]);
    });
});

describe('verify', () => {
    const header = sign({ body, eventId, secret, timestamp: t });
    const check = (overrides = {}) => verify({ header, body, eventId, secret, now: t, ...overrides });

    test('a fresh, untouched webhook is ok', () => {
        expect(check()).toEqual({ ok: true });
    });

    test('299s old is ok, 301s old is too old', () => {
        expect(check({ now: t + 299 })).toEqual({ ok: true });
        expect(check({ now: t + 301 })).toEqual({ ok: false, reason: 'timestamp too old' });
    });

    test('301s in the future is rejected', () => {
        expect(check({ now: t - 301 })).toEqual({ ok: false, reason: 'timestamp too far in the future' });
    });

    test('changing t in the header breaks the signature', () => {
        const forged = header.replace(`t=${t}`, `t=${t + 600}`);
        expect(check({ header: forged, now: t + 600 })).toEqual({ ok: false, reason: 'signature mismatch' });
    });

    test.each([
        ['the body changed by one character', { body: body.replace('123', '124') }],
        ['a different event id', { eventId: 'evt_other' }],
        ['the wrong secret', { secret: 'whsec_other' }],
    ])('%s → signature mismatch', (_label, overrides) => {
        expect(check(overrides)).toEqual({ ok: false, reason: 'signature mismatch' });
    });

    test.each([
        ['no t', `v1=${hmac(`${t}.${eventId}.${body}`)}`],
        ['no v1', `t=${t}`],
        ['an empty header', ''],
        ['a missing header', undefined],
        ['the old sha256= format', `sha256=${hmac(body)}`],
        ['a t that is not a number', `t=abc,v1=${hmac(`${t}.${eventId}.${body}`)}`],
    ])('%s → malformed header', (_label, value) => {
        expect(check({ header: value })).toEqual({ ok: false, reason: 'malformed header' });
    });

    test('a v1 of the wrong length is a mismatch, not a crash', () => {
        expect(check({ header: `t=${t},v1=abc` })).toEqual({ ok: false, reason: 'signature mismatch' });
    });

    test('two v1 entries where only the second matches is ok (secret rotation)', () => {
        const good = hmac(`${t}.${eventId}.${body}`);
        const old = hmac(`${t}.${eventId}.${body}`, 'whsec_old');
        expect(check({ header: `t=${t},v1=${old},v1=${good}` })).toEqual({ ok: true });
    });

    test('spaces after commas and an unknown v2 are fine', () => {
        const good = hmac(`${t}.${eventId}.${body}`);
        expect(check({ header: `t=${t}, v1=${good}, v2=whatever` })).toEqual({ ok: true });
    });

    test('now defaults to the current time', () => {
        const fresh = Math.floor(Date.now() / 1000);
        const freshHeader = sign({ body, eventId, secret, timestamp: fresh });
        expect(verify({ header: freshHeader, body, eventId, secret })).toEqual({ ok: true });
        expect(verify({ header, body, eventId, secret })).toEqual({ ok: false, reason: 'timestamp too old' });
    });
});
