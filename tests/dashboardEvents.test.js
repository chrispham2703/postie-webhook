const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { PrismaClient } = require('@prisma/client');

jest.mock('../src/config/rabbitmq.js', () => ({ publish: jest.fn() }));

const { publish } = require('../src/config/rabbitmq.js');
const dashboardEventsRouter = require('../src/routes/dashboardEvents.js');
const { sign } = require('../src/utils/jwt.js');

const prisma = new PrismaClient();

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/dashboard/events', dashboardEventsRouter);
    return app;
}

// Uses the seed org ('org_test_1' / 'app_test_1' from prisma/seed.js) rather
// than an isolated test DB, per CLAUDE.md. Also spins up one throwaway org to
// prove events don't leak across orgs.
describe('/api/dashboard/events (integration, needs docker compose up + seed)', () => {
    const orgId = 'org_test_1';
    let token;
    let eventId1;
    let eventId2;
    let cancelledEventId;
    let cancelledDeliveryId;

    const otherOrgId = `org_dashevttest_${crypto.randomUUID()}`;
    let otherToken;
    let otherEventId;

    beforeAll(async () => {
        token = sign({ id: 'u_dash_test', orgId, role: 'owner' });

        eventId1 = `evt_dashtest_${crypto.randomUUID()}`;
        eventId2 = `evt_dashtest_${crypto.randomUUID()}`;
        await prisma.event.create({
            data: { id: eventId1, appId: 'app_test_1', eventType: 'dashboard.test', payload: { seq: 1 } },
        });
        await prisma.event.create({
            data: { id: eventId2, appId: 'app_test_1', eventType: 'dashboard.test', payload: { seq: 2 } },
        });

        cancelledEventId = `evt_dashtest_${crypto.randomUUID()}`;
        cancelledDeliveryId = `del_dashtest_${crypto.randomUUID()}`;
        await prisma.event.create({
            data: { id: cancelledEventId, appId: 'app_test_1', eventType: 'dashboard.test', payload: { seq: 3 } },
        });
        await prisma.delivery.create({
            data: { id: cancelledDeliveryId, eventId: cancelledEventId, endpointId: 'ep_test_1', status: 'cancelled' },
        });

        await prisma.organization.create({
            data: { id: otherOrgId, name: 'Dashboard Events Other Org', slug: `dash-evt-other-${Date.now()}` },
        });
        const otherApp = await prisma.application.create({
            data: {
                id: `app_${crypto.randomUUID()}`,
                orgId: otherOrgId,
                name: 'Other App',
                uid: `other-app-${Date.now()}`,
            },
        });
        otherEventId = `evt_${crypto.randomUUID()}`;
        await prisma.event.create({
            data: { id: otherEventId, appId: otherApp.id, eventType: 'other.event', payload: {} },
        });
        otherToken = sign({ id: 'u_other', orgId: otherOrgId, role: 'owner' });
    });

    afterAll(async () => {
        await prisma.event.deleteMany({ where: { id: { in: [eventId1, eventId2, cancelledEventId, otherEventId] } } });
        await prisma.application.deleteMany({ where: { orgId: otherOrgId } });
        await prisma.organization.delete({ where: { id: otherOrgId } });
        await prisma.$disconnect();
    });

    test('401s with no Authorization header', async () => {
        const res = await request(buildApp()).get('/api/dashboard/events');
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('401s with a malformed Authorization header (no Bearer scheme)', async () => {
        const res = await request(buildApp())
            .get('/api/dashboard/events')
            .set('Authorization', 'not-a-bearer-header');
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('401s with an invalid/bogus token', async () => {
        const res = await request(buildApp())
            .get('/api/dashboard/events')
            .set('Authorization', 'Bearer this.is.not.a.valid.jwt');
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    test('lists events for the caller org, including deliveries, in a paginated envelope', async () => {
        const res = await request(buildApp())
            .get('/api/dashboard/events')
            .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.meta).toHaveProperty('hasMore');
        expect(res.body.meta).toHaveProperty('nextCursor');

        const found = res.body.data.find((e) => e.id === eventId1);
        expect(found).toBeDefined();
        expect(Array.isArray(found.deliveries)).toBe(true);

        expect(res.body.data.some((e) => e.id === otherEventId)).toBe(false);
    });

    // docs/SMALL_SECURITY_FIXES.md B: a repeated cursor used to reach Prisma and 500.
    test('422s when cursor is sent twice', async () => {
        const res = await request(buildApp())
            .get('/api/dashboard/events?cursor=evt_a&cursor=evt_b')
            .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    test('paginates with limit and returns a nextCursor when more rows remain', async () => {
        const res = await request(buildApp())
            .get('/api/dashboard/events')
            .query({ limit: 1 })
            .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.data.length).toBe(1);
        expect(res.body.meta.hasMore).toBe(true);
        expect(res.body.meta.nextCursor).toBe(res.body.data[0].id);
    });

    test('does not leak org_test_1 events to a different org', async () => {
        const res = await request(buildApp())
            .get('/api/dashboard/events')
            .set('Authorization', `Bearer ${otherToken}`);

        expect(res.status).toBe(200);
        expect(res.body.data.some((e) => e.id === eventId1)).toBe(false);
        expect(res.body.data.some((e) => e.id === otherEventId)).toBe(true);
    });

    test('filters by status=cancelled and shows the cancelled delivery on the event detail', async () => {
        const listRes = await request(buildApp())
            .get('/api/dashboard/events')
            .query({ status: 'cancelled' })
            .set('Authorization', `Bearer ${token}`);

        expect(listRes.status).toBe(200);
        expect(listRes.body.data.some((e) => e.id === cancelledEventId)).toBe(true);

        const detailRes = await request(buildApp())
            .get(`/api/dashboard/events/${cancelledEventId}`)
            .set('Authorization', `Bearer ${token}`);

        expect(detailRes.status).toBe(200);
        const delivery = detailRes.body.data.deliveries.find((d) => d.id === cancelledDeliveryId);
        expect(delivery).toBeDefined();
        expect(delivery.status).toBe('cancelled');
    });

    describe('replay a failed delivery', () => {
        let replayEventId;

        beforeEach(async () => {
            publish.mockReset();
            replayEventId = `evt_dashtest_${crypto.randomUUID()}`;
            await prisma.event.create({
                data: { id: replayEventId, appId: 'app_test_1', eventType: 'dashboard.test', payload: { seq: 4 } },
            });
        });

        afterEach(async () => {
            await prisma.event.deleteMany({ where: { id: replayEventId } });
        });

        async function makeDelivery(status = 'failed_permanent', endpointId = 'ep_test_1') {
            const id = `del_dashtest_${crypto.randomUUID()}`;
            await prisma.delivery.create({
                data: { id, eventId: replayEventId, endpointId, status, attemptCount: 7 },
            });
            await prisma.deliveryAttempt.create({
                data: { id: `att_${crypto.randomUUID()}`, deliveryId: id, attemptNum: 7, statusCode: 500 },
            });
            return id;
        }

        function replay(deliveryId, { as = token, eventId = replayEventId } = {}) {
            return request(buildApp())
                .post(`/api/dashboard/events/${eventId}/deliveries/${deliveryId}/replay`)
                .set('Authorization', `Bearer ${as}`);
        }

        const stored = (id) => prisma.delivery.findUnique({ where: { id }, include: { attempts: true } });

        test('queues it again from attempt 0 and keeps the old attempts', async () => {
            const id = await makeDelivery();
            const res = await replay(id);

            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({ id, eventId: replayEventId, status: 'pending', attemptCount: 0 });
            expect(publish).toHaveBeenCalledWith(id);

            const fresh = await stored(id);
            expect(fresh.status).toBe('pending');
            expect(fresh.attemptCount).toBe(0);
            expect(fresh.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
            expect(fresh.attempts).toHaveLength(1);
        });

        test('an admin can replay, a member cannot', async () => {
            const id = await makeDelivery();
            const member = sign({ id: 'u_member', orgId, role: 'member' });
            const admin = sign({ id: 'u_admin', orgId, role: 'admin' });

            expect((await replay(id, { as: member })).status).toBe(403);
            expect((await stored(id)).status).toBe('failed_permanent');
            expect((await replay(id, { as: admin })).status).toBe(200);
        });

        test('404s for another org, an unknown id, or the wrong event', async () => {
            const id = await makeDelivery();

            expect((await replay(id, { as: otherToken })).status).toBe(404);
            expect((await replay('del_nope')).status).toBe(404);
            expect((await replay(id, { eventId: eventId1 })).status).toBe(404);
            expect((await stored(id)).status).toBe('failed_permanent');
            expect(publish).not.toHaveBeenCalled();
        });

        test.each(['pending', 'delivered', 'cancelled'])('409s for a %s delivery', async (status) => {
            const id = await makeDelivery(status);
            const res = await replay(id);

            expect(res.status).toBe(409);
            expect(res.body.error.code).toBe('NOT_REPLAYABLE');
            expect((await stored(id)).attemptCount).toBe(7);
        });

        test('409s when the endpoint is disabled', async () => {
            const endpointId = `ep_dashtest_${crypto.randomUUID()}`;
            await prisma.endpoint.create({
                data: { id: endpointId, appId: 'app_test_1', url: 'https://203.0.113.10/hook', secret: 'whsec_x', filterTypes: ['none'], disabled: true },
            });
            const id = await makeDelivery('failed_permanent', endpointId);
            const res = await replay(id);

            expect(res.status).toBe(409);
            expect(res.body.error.code).toBe('ENDPOINT_DISABLED');
            expect((await stored(id)).status).toBe('failed_permanent');
            await prisma.endpoint.delete({ where: { id: endpointId } });
        });

        test('two clicks at once replay it once', async () => {
            const id = await makeDelivery();
            const results = await Promise.all([replay(id), replay(id)]);

            expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
            expect(publish).toHaveBeenCalledTimes(1);
        });

        test('still succeeds when the queue is down, leaving the row due for retryPoller', async () => {
            const id = await makeDelivery();
            publish.mockImplementation(() => { throw new Error('Channel not initialized'); });
            const res = await replay(id);

            expect(res.status).toBe(200);
            const fresh = await stored(id);
            expect(fresh.status).toBe('pending');
            expect(fresh.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
        });
    });
});
