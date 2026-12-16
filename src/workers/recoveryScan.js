require('dotenv').config();
const { connect, close, publish } = require('../config/rabbitmq');
const { onShutdown } = require('../utils/shutdown');
const { createDeliveries } = require('../services/deliveryService');
const { recordHeartbeat, startWatchdog } = require('../services/monitorService');

const prisma = require('../db');
const SCAN_INTERVAL_MS = 60 * 1000;
const STUCK_AFTER_MS = 5 * 60 * 1000;
const MAX_RECOVERY_ATTEMPTS = 3;

// docs/ARCHITECTURE.md §16: a "received" event with no worker ack proof, or a
// "queue_failed" event, might just be silently lost. This job re-fans-out and
// re-publishes those events. createDeliveries() is upsert-based so calling it
// again for the same event never creates duplicate Delivery rows.
async function scanOnce() {
    const stuckEvents = await prisma.event.findMany({
        where: {
            recoveryAttempts: { lt: MAX_RECOVERY_ATTEMPTS },
            OR: [
                { status: 'queue_failed' },
                { status: 'received', createdAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
            ],
        },
    });

    for (const event of stuckEvents) {
        try {
            const deliveries = await createDeliveries(event);
            const pending = deliveries.filter((d) => d.status === 'pending');
            for (const delivery of pending) {
                publish(delivery.id);
            }

            await prisma.event.update({
                where: { id: event.id },
                data: { status: 'received', recoveryAttempts: { increment: 1 } },
            });
            console.log(`[recoveryScan] recovered event ${event.id}, requeued ${pending.length} delivery(ies)`);
        } catch (err) {
            console.error(`[recoveryScan] failed to recover event ${event.id}:`, err.message);
        }
    }

    const exhausted = await prisma.event.count({
        where: { recoveryAttempts: { gte: MAX_RECOVERY_ATTEMPTS } },
    });
    if (exhausted > 0) {
        console.warn(`[recoveryScan] ${exhausted} event(s) exhausted recovery attempts — needs human inspection`);
    }
}

async function start() {
    await connect();
    console.log(`[recoveryScan] scanning every ${SCAN_INTERVAL_MS}ms`);
    // One tick at a time: a slow one is never overlapped, and stop() only has
    // one to wait for.
    let running = null;
    const tick = () => {
        if (running) return;
        running = scanOnce()
            .then(() => recordHeartbeat('recoveryScan'))
            .catch((err) => console.error('[recoveryScan] scan failed:', err.message))
            .finally(() => { running = null; });
    };
    tick();
    const timer = setInterval(tick, SCAN_INTERVAL_MS);
    // Both look for what's stuck, so the watchdog lives here (docs/DELIVERY_MONITORING.md).
    const stopWatchdog = startWatchdog();

    // Called on SIGTERM: no new ticks, let the current one finish, then close.
    return async function stop() {
        clearInterval(timer);
        await running;
        await stopWatchdog();
        await close();
        await prisma.$disconnect();
    };
}

module.exports = { scanOnce, start };

if (require.main === module) {
    start()
        .then((stop) => onShutdown('recoveryScan', stop))
        .catch((err) => {
            console.error('[recoveryScan] failed to start:', err.message);
            process.exit(1);
        });
}
