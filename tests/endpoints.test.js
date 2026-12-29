const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { PrismaClient } = require('@prisma/client');
const endpointRouter = require('../src/routes/endpoints.js');
const { hashKey } = require('../src/middleware/apiKeyAuth.js');

const prisma = new PrismaClient();
const VALID_KEY = 'postie_test_key_do_not_use_in_prod';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/endpoints', endpointRouter);
    return app;
}

describe('POST /api/endpoints', () => {
    test('401s with no Authorization header', async () => {
        const res = await request(buildApp()).post('/api/endpoints').send({});
        expect(res.status).toBe(401);
    });
});

// Needs the real Postgres from docker-compose, seeded via `node prisma/seed.js`.
describe('/api/endpoints (integration, needs docker compose up + seed)', () => {
    let createdId;

    test('creates an endpoint for an owned app', async () => {
        const res = await request(buildApp())
            .post('/api/endpoints')
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ appId: 'app_test_1', url: 'https://203.0.113.10/hook', filterTypes: ['order.shipped'] });

        expect(res.status).toBe(201);
        expect(res.body.data.secret).toMatch(/^whsec_/);
        createdId = res.body.data.id;
    });

    test('lists it back for the owning org, without the secret', async () => {
        const res = await request(buildApp()).get('/api/endpoints').set('Authorization', `Bearer ${VALID_KEY}`);
        expect(res.status).toBe(200);
        const found = res.body.data.find((e) => e.id === createdId);
        expect(found).toBeDefined();
        expect(found.secret).toBeUndefined();
    });

    test('GET by id also omits the secret', async () => {
        const res = await request(buildApp())
            .get(`/api/endpoints/${createdId}`)
            .set('Authorization', `Bearer ${VALID_KEY}`);
        expect(res.status).toBe(200);
        expect(res.body.data.secret).toBeUndefined();
    });

    test('PATCH can disable it without deleting it', async () => {
        const res = await request(buildApp())
            .patch(`/api/endpoints/${createdId}`)
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ disabled: true });

        expect(res.status).toBe(200);
        expect(res.body.data.disabled).toBe(true);
    });

    test('PATCH accepts disabled: false', async () => {
        const res = await request(buildApp())
            .patch(`/api/endpoints/${createdId}`)
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ disabled: false });
        expect(res.status).toBe(200);
        expect(res.body.data.disabled).toBe(false);

        // put it back, so it doesn't get deliveries in other test files
        await request(buildApp())
            .patch(`/api/endpoints/${createdId}`)
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ disabled: true });
    });

    // Own throwaway org, so a failed assertion can't leave rows in the seed app.
    describe('disabling cancels pending deliveries', () => {
        const orgId = `org_eptest_${crypto.randomUUID()}`;
        const appId = `app_eptest_${crypto.randomUUID()}`;
        const rawKey = `test_${crypto.randomUUID()}`;

        beforeAll(async () => {
            await prisma.organization.create({ data: { id: orgId, name: 'Endpoint Cancel Test Org', slug: `ep-cancel-${Date.now()}` } });
            await prisma.application.create({ data: { id: appId, orgId, name: 'Endpoint Cancel Test App' } });
            await prisma.apiKey.create({
                data: { id: `key_${crypto.randomUUID()}`, keyHash: hashKey(rawKey), prefix: rawKey.slice(0, 12), name: 'cancel test key', orgId },
            });
        });

        afterAll(async () => {
            await prisma.organization.delete({ where: { id: orgId } }); // cascades key/app/endpoint/event/delivery
        });

        test('PATCH disabled: true cancels the endpoint\'s pending deliveries right away', async () => {
            const created = await request(buildApp())
                .post('/api/endpoints')
                .set('Authorization', `Bearer ${rawKey}`)
                .send({ appId, url: 'https://203.0.113.10/hook' });
            const endpointId = created.body.data.id;
            const event = await prisma.event.create({
                data: { id: `evt_${crypto.randomUUID()}`, appId, eventType: 'order.created', payload: { a: 1 } },
            });
            const pending = await prisma.delivery.create({
                data: { id: `del_${crypto.randomUUID()}`, eventId: event.id, endpointId, attemptCount: 2, nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000) },
            });

            const res = await request(buildApp())
                .patch(`/api/endpoints/${endpointId}`)
                .set('Authorization', `Bearer ${rawKey}`)
                .send({ disabled: true });
            expect(res.status).toBe(200);

            const fresh = await prisma.delivery.findUnique({ where: { id: pending.id } });
            expect(fresh.status).toBe('cancelled');
            expect(fresh.nextAttemptAt).toBeNull();
        });
    });

    test('POST 422s when appId is an array', async () => {
        const res = await request(buildApp())
            .post('/api/endpoints')
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ appId: ['app_test_1', 'app_test_1'], url: 'https://203.0.113.10/hook' });
        expect(res.status).toBe(422);
    });

    test('POST 422s when url is an array', async () => {
        const res = await request(buildApp())
            .post('/api/endpoints')
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ appId: 'app_test_1', url: ['https://203.0.113.10/hook', 'https://example.com'] });
        expect(res.status).toBe(422);
    });

    test('PATCH 422s when url is an array', async () => {
        const res = await request(buildApp())
            .patch(`/api/endpoints/${createdId}`)
            .set('Authorization', `Bearer ${VALID_KEY}`)
            .send({ url: ['https://203.0.113.10/hook', 'https://example.com'] });
        expect(res.status).toBe(422);
    });

    describe('internal addresses (SSRF)', () => {
        const PRIVATE_MSG = 'url must not point to a private or internal address';

        test('POST with the metadata address 422s with a clear reason, and creates nothing', async () => {
            const url = `http://169.254.169.254/latest/meta-data/${crypto.randomUUID()}`;
            const res = await request(buildApp())
                .post('/api/endpoints')
                .set('Authorization', `Bearer ${VALID_KEY}`)
                .send({ appId: 'app_test_1', url });

            expect(res.status).toBe(422);
            expect(res.body.details).toEqual([{ path: 'url', msg: PRIVATE_MSG }]);
            expect(await prisma.endpoint.findFirst({ where: { url } })).toBeNull();
        });

        test('POST with localhost 422s with the private-address reason, not the generic one', async () => {
            const res = await request(buildApp())
                .post('/api/endpoints')
                .set('Authorization', `Bearer ${VALID_KEY}`)
                .send({ appId: 'app_test_1', url: 'http://localhost:3000' });

            expect(res.status).toBe(422);
            expect(res.body.details).toEqual([{ path: 'url', msg: PRIVATE_MSG }]);
        });

        test('POST with a non-http scheme 422s', async () => {
            const res = await request(buildApp())
                .post('/api/endpoints')
                .set('Authorization', `Bearer ${VALID_KEY}`)
                .send({ appId: 'app_test_1', url: 'ftp://example.com' });

            expect(res.status).toBe(422);
            expect(res.body.details).toEqual([{ path: 'url', msg: 'url must be an http or https URL' }]);
        });

        test('PATCH to a loopback url 422s and leaves the stored url alone', async () => {
            const before = await prisma.endpoint.findUnique({ where: { id: createdId } });
            const res = await request(buildApp())
                .patch(`/api/endpoints/${createdId}`)
                .set('Authorization', `Bearer ${VALID_KEY}`)
                .send({ url: 'http://127.0.0.1' });

            expect(res.status).toBe(422);
            expect(res.body.details).toEqual([{ path: 'url', msg: PRIVATE_MSG }]);
            const after = await prisma.endpoint.findUnique({ where: { id: createdId } });
            expect(after.url).toBe(before.url);
        });
    });

    test.each([['"true"', 'true'], ['1', 1], ['[true]', [true]]])(
        'PATCH 422s when disabled is %s instead of a boolean',
        async (_label, disabled) => {
            const res = await request(buildApp())
                .patch(`/api/endpoints/${createdId}`)
                .set('Authorization', `Bearer ${VALID_KEY}`)
                .send({ disabled });
            expect(res.status).toBe(422);
        }
    );

    describe('cross-org isolation', () => {
        const otherOrgId = 'org_test_isolation_temp';
        const otherRawKey = `temp_${crypto.randomUUID()}`;

        beforeAll(async () => {
            const org = await prisma.organization.create({
                data: { id: otherOrgId, name: 'Isolation Test Org', slug: `isolation-test-${Date.now()}` },
            });
            await prisma.apiKey.create({
                data: {
                    id: `key_${crypto.randomUUID()}`,
                    keyHash: hashKey(otherRawKey),
                    prefix: otherRawKey.slice(0, 12),
                    name: 'isolation test key',
                    orgId: org.id,
                },
            });
        });

        afterAll(async () => {
            await prisma.apiKey.deleteMany({ where: { orgId: otherOrgId } });
            await prisma.organization.delete({ where: { id: otherOrgId } });
            await prisma.$disconnect();
        });

        test('a different org cannot see this endpoint', async () => {
            const list = await request(buildApp()).get('/api/endpoints').set('Authorization', `Bearer ${otherRawKey}`);
            expect(list.body.data.some((e) => e.id === createdId)).toBe(false);

            const get = await request(buildApp())
                .get(`/api/endpoints/${createdId}`)
                .set('Authorization', `Bearer ${otherRawKey}`);
            expect(get.status).toBe(404);
        });
    });
});
