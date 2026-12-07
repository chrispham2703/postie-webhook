const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sign } = require('../src/utils/signature');

// The receiver code in docs/VERIFYING_WEBHOOKS.md is what customers copy. Take
// the function straight out of the doc and check it against what the worker
// really signs, so the doc can't drift from src/utils/signature.js unnoticed.
const doc = fs.readFileSync(path.join(__dirname, '../docs/VERIFYING_WEBHOOKS.md'), 'utf8');
const source = doc.match(/function verifyPostie[\s\S]*?\n\}\n/)?.[0];
const verifyPostie = source && new Function('crypto', `${source}\nreturn verifyPostie;`)(crypto);

const secret = 'whsec_docs_test';
const eventId = 'evt_doc_1';
const body = JSON.stringify({ orderId: 42, total: 19.5 });
const now = () => Math.floor(Date.now() / 1000);

describe('the verify function in docs/VERIFYING_WEBHOOKS.md', () => {
    test('was found in the doc', () => {
        expect(typeof verifyPostie).toBe('function');
    });

    test('accepts what the worker signs', () => {
        const header = sign({ body, eventId, secret, timestamp: now() });
        expect(verifyPostie(header, body, eventId, secret)).toBe(true);
    });

    test('rejects a changed body, event id, secret or an old timestamp', () => {
        const header = sign({ body, eventId, secret, timestamp: now() });
        expect(verifyPostie(header, JSON.stringify({ orderId: 43 }), eventId, secret)).toBe(false);
        expect(verifyPostie(header, body, 'evt_other', secret)).toBe(false);
        expect(verifyPostie(header, body, eventId, 'whsec_other')).toBe(false);

        const old = sign({ body, eventId, secret, timestamp: now() - 301 });
        expect(verifyPostie(old, body, eventId, secret)).toBe(false);
    });

    test('rejects a missing or malformed header', () => {
        expect(verifyPostie(undefined, body, eventId, secret)).toBe(false);
        expect(verifyPostie('garbage', body, eventId, secret)).toBe(false);
    });

    test('accepts when one of several v1 values matches', () => {
        const header = `${sign({ body, eventId, secret, timestamp: now() })},v1=${'0'.repeat(64)}`;
        expect(verifyPostie(header, body, eventId, secret)).toBe(true);
    });
});

describe('the doc states what the worker really does', () => {
    test('says the body is the payload and names the headers the worker sets', () => {
        const worker = fs.readFileSync(path.join(__dirname, '../src/workers/deliveryWorker.js'), 'utf8');
        expect(worker).toContain('JSON.stringify(event.payload)');
        for (const header of ['X-Postie-Event-Id', 'X-Postie-Event-Type', 'X-Postie-Signature']) {
            expect(worker).toContain(header);
            expect(doc).toContain(header);
        }
        expect(doc).toMatch(/body is your event's `payload`/);
        expect(doc).toMatch(/order can differ/);
    });
});
