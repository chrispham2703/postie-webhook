require('dotenv').config();
const { connect, close, publish } = require('../config/rabbitmq');
const { onShutdown } = require('../utils/shutdown');
const { recordHeartbeat } = require('../services/monitorService');

const prisma = require('../db');
const POLL_INTERVAL_MS = 30 * 1000;

// Deliveries that failed at least once get a nextAttemptAt (the backoff ladder
// in src/utils/backoff.js). This poller is the thing that actually wakes them
// back up — the worker only reacts to queue messages, it doesn't watch the clock.
async function pollOnce() {
    const dueDeliveries = await prisma.delivery.findMany({
        where: { status: 'pending', nextAttemptAt: { lte: new Date() } },
    });

    for (const delivery of dueDeliveries) {
        publish(delivery.id);
        console.log(`[retryPoller] requeued delivery ${delivery.id} (attempt ${delivery.attemptCount + 1})`);
    }
}

async function start() {
    await connect();
    console.log(`[retryPoller] polling every ${POLL_INTERVAL_MS}ms`);
    // One tick at a time: a slow one is never overlapped, and stop() only has
    // one to wait for.
    let running = null;
    const tick = () => {
        if (running) return;
        running = pollOnce()
            .then(() => recordHeartbeat('retryPoller'))
            .catch((err) => console.error('[retryPoller] poll failed:', err.message))
            .finally(() => { running = null; });
    };
    tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);

    // Called on SIGTERM: no new ticks, let the current one finish, then close.
    return async function stop() {
        clearInterval(timer);
        await running;
        await close();
        await prisma.$disconnect();
    };
}

module.exports = { pollOnce, start };

if (require.main === module) {
    start()
        .then((stop) => onShutdown('retryPoller', stop))
        .catch((err) => {
            console.error('[retryPoller] failed to start:', err.message);
            process.exit(1);
        });
}
