const crypto = require('crypto');
const prisma = require('../db');
const { PUBLIC_FIELDS: ENDPOINT_PUBLIC_FIELDS } = require('../store/endpointStore.js');

function matchesEvent(endpoint, event) {
    return endpoint.filterTypes.length === 0 || endpoint.filterTypes.includes(event.eventType);
}

async function findMatchingEndpoints(event) {
    const endpoints = await prisma.endpoint.findMany({
        where: {
            appId: event.appId,
            disabled: false,
        },
    });
    return endpoints.filter((endpoint) => matchesEvent(endpoint, event));
}

async function createDeliveries(event) {
    const endpoints = await findMatchingEndpoints(event);

    const deliveries = [];
    for (const endpoint of endpoints) {
        // upsert, not create: this function must be safe to call more than once
        // for the same event (the recovery scan re-runs it), without creating duplicate deliveries
        const delivery = await prisma.delivery.upsert({
            where: { eventId_endpointId: { eventId: event.id, endpointId: endpoint.id } },
            update: {},
            create: {
                id: `del_${crypto.randomUUID()}`,
                eventId: event.id,
                endpointId: endpoint.id,
            },
        });
        deliveries.push(delivery);
    }

    return deliveries;
}
// Disabled means stopped for good: cancel everything still waiting the moment
// it's disabled, so re-enabling later can't send it. Finished deliveries
// (delivered / failed_permanent) keep their status.
async function cancelPendingDeliveries(endpointId, client = prisma) {
    return client.delivery.updateMany({
        where: { endpointId, status: 'pending' },
        data: { status: 'cancelled', nextAttemptAt: null },
    });
}

// Saving `disabled` and cancelling its pending deliveries happen together or
// not at all, so a failure can't leave the endpoint half-disabled. Prisma's
// default 5s limit would make disabling an endpoint with a big backlog fail
// every time, so it gets more room.
const TX_TIMEOUT_MS = 30 * 1000;
const TX_MAX_WAIT_MS = 10 * 1000;

async function updateEndpoint(endpointId, data, { cancel = cancelPendingDeliveries } = {}) {
    return prisma.$transaction(async (tx) => {
        const updated = await tx.endpoint.update({
            where: { id: endpointId },
            data,
            select: ENDPOINT_PUBLIC_FIELDS,
        });
        if (data.disabled === true) {
            await cancel(endpointId, tx);
        }
        return updated;
    }, { timeout: TX_TIMEOUT_MS, maxWait: TX_MAX_WAIT_MS });
}

// Puts a failed_permanent delivery back at the start of the retry ladder. Old
// attempts stay in the history. The caller publishes; if that fails,
// retryPoller finds the row because nextAttemptAt is already due.
async function replayDelivery({ deliveryId, eventId, orgId }) {
    const delivery = await prisma.delivery.findFirst({
        where: { id: deliveryId, eventId, event: { app: { orgId } } },
        select: { status: true, endpoint: { select: { disabled: true } } },
    });
    if (!delivery) return { error: 'DELIVERY_NOT_FOUND' };
    if (delivery.status !== 'failed_permanent') return { error: 'NOT_REPLAYABLE' };
    if (delivery.endpoint.disabled) return { error: 'ENDPOINT_DISABLED' };

    // The where repeats the status check, so only one of two clicks changes the row.
    const { count } = await prisma.delivery.updateMany({
        where: { id: deliveryId, status: 'failed_permanent' },
        data: { status: 'pending', attemptCount: 0, nextAttemptAt: new Date() },
    });
    if (count === 0) return { error: 'NOT_REPLAYABLE' };
    return { delivery: { id: deliveryId, eventId, status: 'pending', attemptCount: 0 } };
}

module.exports = {
    matchesEvent,
    findMatchingEndpoints,
    createDeliveries,
    cancelPendingDeliveries,
    updateEndpoint,
    replayDelivery,
};