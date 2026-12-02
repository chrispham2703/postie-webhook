const crypto = require('crypto');
const prisma = require('../src/db');
const { matchesEvent, updateEndpoint, cancelPendingDeliveries } = require('../src/services/deliveryService');

describe('matchesEvent', () => {
    test('an endpoint with empty filterTypes receives every event type', () => {
        const endpoint = { filterTypes: [] };
        expect(matchesEvent(endpoint, { eventType: 'order.created' })).toBe(true);
        expect(matchesEvent(endpoint, { eventType: 'anything.else' })).toBe(true);
    });

    test('an endpoint with filterTypes only receives listed event types', () => {
        const endpoint = { filterTypes: ['order.created', 'order.paid'] };
        expect(matchesEvent(endpoint, { eventType: 'order.created' })).toBe(true);
        expect(matchesEvent(endpoint, { eventType: 'order.cancelled' })).toBe(false);
    });
});

// docs/SMALL_SECURITY_FIXES.md C: disabling saves the flag and cancels pending
// deliveries together, or not at all. Uses its own org (needs docker compose up).
describe('updateEndpoint (integration, needs docker compose up)', () => {
    let org;
    let app;

    beforeAll(async () => {
        org = await prisma.organization.create({
            data: { id: `org_dstest_${crypto.randomUUID()}`, name: 'DS Test Org', slug: `ds-test-${crypto.randomUUID()}` },
        });
        app = await prisma.application.create({
            data: { id: `app_dstest_${crypto.randomUUID()}`, orgId: org.id, name: 'DS Test App' },
        });
    });

    afterAll(async () => {
        await prisma.organization.delete({ where: { id: org.id } }); // cascades
    });

    async function makeEndpointWithPendingDelivery() {
        const target = await prisma.endpoint.create({
            data: { id: `ep_dstest_${crypto.randomUUID()}`, appId: app.id, url: 'https://example.com/hook', secret: 'whsec_test', filterTypes: [] },
        });
        const event = await prisma.event.create({
            data: { id: `evt_dstest_${crypto.randomUUID()}`, appId: app.id, eventType: 'order.shipped', payload: {} },
        });
        const delivery = await prisma.delivery.create({
            data: { id: `del_dstest_${crypto.randomUUID()}`, eventId: event.id, endpointId: target.id },
        });
        return { target, delivery };
    }

    test('disabling saves the flag and cancels pending deliveries', async () => {
        const { target, delivery } = await makeEndpointWithPendingDelivery();

        const updated = await updateEndpoint(target.id, { disabled: true });

        expect(updated.disabled).toBe(true);
        const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
        expect(fresh.status).toBe('cancelled');
    });

    test('if cancelling fails, the endpoint is left exactly as it was', async () => {
        const { target, delivery } = await makeEndpointWithPendingDelivery();
        // Really cancels on the client it's given, then fails, so the test also
        // catches the cancel running outside the transaction.
        const failingCancel = async (id, client) => {
            await cancelPendingDeliveries(id, client);
            throw new Error('db hiccup');
        };

        await expect(updateEndpoint(target.id, { disabled: true }, { cancel: failingCancel }))
            .rejects.toThrow('db hiccup');

        const freshEndpoint = await prisma.endpoint.findUnique({ where: { id: target.id } });
        expect(freshEndpoint.disabled).toBe(false);
        const freshDelivery = await prisma.delivery.findUnique({ where: { id: delivery.id } });
        expect(freshDelivery.status).toBe('pending');
    });

    test('an update without disabled leaves pending deliveries alone', async () => {
        const { target, delivery } = await makeEndpointWithPendingDelivery();

        await updateEndpoint(target.id, { description: 'renamed' });

        const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
        expect(fresh.status).toBe('pending');
    });
});
