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

module.exports = { matchesEvent, findMatchingEndpoints, createDeliveries, cancelPendingDeliveries, updateEndpoint };