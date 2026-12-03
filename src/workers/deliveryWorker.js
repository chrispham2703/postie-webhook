require('dotenv').config();
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const amqplib = require('amqplib');
const axios = require('axios');
const { sign } = require('../utils/signature');
const { getDelayMs, MAX_ATTEMPTS } = require('../utils/backoff');
const { sendEndpointFailureAlert } = require('../utils/email');
const { findOrgOwnerEmail } = require('../services/applicationService');
const { canCallEndpoint, recordFailure, recordSuccess } = require('../services/circuitBreakerService');
const { checkIpLiteral, safeLookup, warnIfPrivateAllowed } = require('../utils/safeUrl');
const { onShutdown } = require('../utils/shutdown');

const prisma = require('../db');
const QUEUE_NAME = 'event.deliver';
const TIMEOUT_MS = 5000;
// Two missed heartbeats close the connection, so a silent network drop is
// noticed in ~30s instead of ~2min with the server default.
const HEARTBEAT_SECONDS = 15;
// Under onShutdown's 10s cap, so closing the connection and the DB still
// fits after a slow send.
const DRAIN_TIMEOUT_MS = 8 * 1000;
const PREFETCH = 10;
// How long a claimed delivery is held. If the worker dies mid-send,
// retryPoller sends it again once this runs out. Must stay well above
// TIMEOUT_MS, or a slow send outlives its hold and gets sent twice.
const CLAIM_HOLD_MS = 60 * 1000;
// The endpoint can be disabled (and the delivery cancelled) while a send is in
// flight. Failure-path writes must not undo that; the delivered write still
// records what actually happened.
const NOT_CANCELLED = { status: { not: 'cancelled' } };
// Every send resolves the host through safeLookup, which refuses internal
// addresses (docs/SSRF_ENDPOINT_URLS.md).
const httpAgent = new http.Agent({ lookup: safeLookup });
const httpsAgent = new https.Agent({ lookup: safeLookup });

function withHeartbeat(url) {
    const parsed = new URL(url);
    parsed.searchParams.set('heartbeat', String(HEARTBEAT_SECONDS));
    return parsed.toString();
}

// No in-process reconnect: on any drop we finish what's in hand and exit, and
// Railway starts a clean process (docs/WORKER_RECONNECT.md). Unacked messages
// go back to the queue when the connection dies.
async function start({
    connect = amqplib.connect,
    handle = handleDelivery,
    exit = process.exit,
    drainTimeoutMs = DRAIN_TIMEOUT_MS,
} = {}) {
    const connection = await connect(withHeartbeat(process.env.RABBITMQ_URL));
    const channel = await connection.createChannel();
    const inFlight = new Set();
    let shuttingDown = false;
    let draining = null;
    let consumerTag = null;
    let lostConnection = false;
    let stopping = false;

    // Stop taking messages and wait (capped) for the ones in hand. Every
    // caller waits on the same drain, so a SIGTERM during a connection-loss
    // drain still waits for the send in progress.
    function drain(reason) {
        if (!draining) {
            shuttingDown = true;
            console.error(`[deliveryWorker] ${reason}, finishing ${inFlight.size} in-flight delivery(ies) then exiting`);
            // So the broker stops handing us new messages while we wait.
            if (consumerTag) Promise.resolve().then(() => channel.cancel(consumerTag)).catch(() => {});
            draining = (async () => {
                let timer;
                const cap = new Promise((resolve) => { timer = setTimeout(resolve, drainTimeoutMs); });
                await Promise.race([Promise.allSettled(inFlight), cap]);
                clearTimeout(timer);
            })();
        }
        return draining;
    }

    // A lost connection. A deploy's SIGTERM goes through stop() instead, and
    // onShutdown picks the exit code.
    async function shutdown(reason) {
        if (lostConnection || stopping) return;
        lostConnection = true;
        await drain(reason);
        if (!stopping) exit(1);
    }

    async function stop() {
        stopping = true;
        await drain('stopping');
        try {
            await connection.close();
        } catch {
            // Already closed; nothing left to hand back.
        }
    }

    connection.on('error', (err) => shutdown(`connection error: ${err.message}`));
    connection.on('close', () => shutdown('connection closed'));
    channel.on('error', (err) => shutdown(`channel error: ${err.message}`));
    channel.on('close', () => shutdown('channel closed'));

    await channel.assertQueue(QUEUE_NAME, { durable: true });
    // Without a cap the broker hands over the whole backlog at once and every
    // message runs in parallel, all waiting on one DB pool.
    await channel.prefetch(PREFETCH);
    console.log('[deliveryWorker] connected, waiting for messages...');

    ({ consumerTag } = await channel.consume(QUEUE_NAME, (msg) => {
        if (!msg) {
            shutdown('consumer cancelled by broker');
            return;
        }
        // Left unacked, it goes back to the queue when we exit.
        if (shuttingDown) return;

        const work = processMessage(channel, msg, handle);
        inFlight.add(work);
        work.finally(() => inFlight.delete(work));
    }));

    return { stop };
}

async function processMessage(channel, msg, handle) {
    let deliveryId;
    let ok = false;
    try {
        ({ deliveryId } = JSON.parse(msg.content.toString()));
        await handle(deliveryId);
        ok = true;
    } catch (err) {
        console.error(`[deliveryWorker] error handling ${deliveryId ?? 'unparseable message'}:`, err.message);
    }

    try {
        if (ok) channel.ack(msg);
        else channel.nack(msg, false, false);
    } catch (err) {
        // Channel already gone; the broker redelivers this message.
        console.error(`[deliveryWorker] could not ack ${deliveryId}:`, err.message);
    }
}

async function handleDelivery(deliveryId) {
    const delivery = await prisma.delivery.findUnique({
        where: { id: deliveryId },
        include: { event: true, endpoint: { include: { app: true } } },
    });
    if (!delivery) {
        console.warn(`[deliveryWorker] delivery ${deliveryId} not found`);
        return;
    }

    const { event, endpoint } = delivery;

    // Cancelled is final: a stale duplicate message after the endpoint is
    // re-enabled must not send it.
    if (delivery.status === 'cancelled') {
        console.log(`[deliveryWorker] delivery ${delivery.id} already cancelled, skipping`);
        return;
    }

    // Disabled means stopped for good, not paused. Disabling already cancels
    // pending deliveries; this catches messages that were in the queue.
    // Checked before the circuit breaker so a paused circuit can't reschedule
    // it or claim the probe slot. Only pending rows: a stale duplicate of a
    // delivered / failed_permanent one keeps its status.
    if (endpoint.disabled) {
        await prisma.delivery.updateMany({
            where: { id: delivery.id, status: 'pending' },
            data: { status: 'cancelled', nextAttemptAt: null },
        });
        console.log(`[deliveryWorker] delivery ${delivery.id} not sent (endpoint ${endpoint.id} is disabled)`);
        return;
    }

    // The queue can hold several copies of one delivery (retryPoller and
    // recoveryScan both re-publish). One conditional update decides which copy
    // sends: the rest find it already held, finished, or not due yet. Checked
    // before the circuit breaker so a duplicate can't take the probe slot.
    const now = new Date();
    const { count: claimed } = await prisma.delivery.updateMany({
        where: {
            id: delivery.id,
            status: 'pending',
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        },
        data: { nextAttemptAt: new Date(now.getTime() + CLAIM_HOLD_MS) },
    });
    if (claimed === 0) {
        console.log(`[deliveryWorker] delivery ${delivery.id} is not due or already handled, skipping duplicate`);
        return;
    }

    const decision = await canCallEndpoint(endpoint.id, new Date());
    if (!decision.allowed) {
        // Circuit open — don't call a broken endpoint, don't burn an attempt.
        // Re-fetch the endpoint since canCallEndpoint may have just claimed
        // the probe slot (pushing pausedUntil forward) in a concurrent call.
        const fresh = await prisma.endpoint.findUnique({ where: { id: endpoint.id } });
        if (!fresh.pausedUntil) {
            // Closed again in the meantime (another worker's success). Keep the
            // claim hold so retryPoller sends it, instead of nulling it out.
            console.log(`[deliveryWorker] delivery ${delivery.id} -> circuit closed meanwhile for endpoint ${endpoint.id}, retrying after the hold`);
            return;
        }
        await prisma.delivery.updateMany({
            where: { id: delivery.id, ...NOT_CANCELLED },
            data: { nextAttemptAt: fresh.pausedUntil },
        });
        console.log(`[deliveryWorker] delivery ${delivery.id} -> circuit open for endpoint ${endpoint.id}, skipping until ${fresh.pausedUntil.toISOString()}`);
        return;
    }

    // Stringified once: the receiver verifies the bytes it gets, so sign those.
    // `timestamp` is this attempt's send time, so a retry hours later still
    // passes the receiver's 5-minute window.
    const body = JSON.stringify(event.payload);
    const signature = sign({
        body,
        eventId: event.id,
        secret: endpoint.secret,
        timestamp: Math.floor(Date.now() / 1000),
    });

    let statusCode;
    let responseBody;
    let blocked = false;
    const startedAt = Date.now();

    try {
        checkIpLiteral(endpoint.url);
        const res = await axios.post(endpoint.url, body, {
            headers: {
                'Content-Type': 'application/json',
                'X-Postie-Event-Id': event.id,
                'X-Postie-Event-Type': event.eventType,
                'X-Postie-Signature': signature,
            },
            // Send `body` as is; axios must not re-serialize it.
            transformRequest: [(data) => data],
            timeout: TIMEOUT_MS,
            // `timeout` only counts silence; this caps the whole request.
            signal: AbortSignal.timeout(TIMEOUT_MS),
            validateStatus: () => true,
            httpAgent,
            httpsAgent,
            // A redirect could point inside; it's recorded as a failed attempt.
            maxRedirects: 0,
            // An HTTP_PROXY variable would otherwise route around the agents.
            proxy: false,
        });
        statusCode = res.status;
        responseBody = JSON.stringify(res.data).slice(0, 1000);
    } catch (err) {
        blocked = err.code === 'ERR_BLOCKED_ADDRESS';
        statusCode = ['ECONNABORTED', 'ERR_CANCELED'].includes(err.code) ? 408 : 0;
        responseBody = err.code === 'ERR_CANCELED'
            ? `timeout of ${TIMEOUT_MS}ms exceeded`
            : err.message || err.code || 'request failed';
    }

    const durationMs = Date.now() - startedAt;
    const ok = statusCode >= 200 && statusCode < 300;
    const attemptNum = delivery.attemptCount + 1;

    await prisma.deliveryAttempt.create({
        data: {
            id: `att_${crypto.randomUUID()}`,
            deliveryId: delivery.id,
            attemptNum,
            statusCode,
            responseBody,
            durationMs,
        },
    });

    if (ok) {
        await recordSuccess(endpoint.id);
        await prisma.delivery.update({
            where: { id: delivery.id },
            data: { status: 'delivered', attemptCount: attemptNum, nextAttemptAt: null },
        });
        console.log(`[deliveryWorker] delivery ${delivery.id} -> delivered (status ${statusCode})`);
        return;
    }

    await recordFailure(endpoint.id, new Date());

    // Blocked isn't retried: it's an internal address, not a flaky endpoint.
    // MAX_ATTEMPTS and the ladder's end must agree (docs/RETRY_LADDER_ATTEMPTS.md).
    const delayMs = getDelayMs(attemptNum);
    if (blocked || attemptNum >= MAX_ATTEMPTS || delayMs === null) {
        const { count } = await prisma.delivery.updateMany({
            where: { id: delivery.id, ...NOT_CANCELLED },
            data: { status: 'failed_permanent', attemptCount: attemptNum, nextAttemptAt: null },
        });
        if (count === 0) {
            console.log(`[deliveryWorker] delivery ${delivery.id} was cancelled mid-send, no alert`);
            return;
        }
        console.log(blocked
            ? `[deliveryWorker] delivery ${delivery.id} -> failed_permanent (${responseBody})`
            : `[deliveryWorker] delivery ${delivery.id} -> failed_permanent after ${attemptNum} attempts`);
        const ownerEmail = await findOrgOwnerEmail(endpoint.appId);
        if (ownerEmail) {
            const { error } = await sendEndpointFailureAlert({ to: ownerEmail, appName: endpoint.app.name, endpointUrl: endpoint.url });
            if (error) {
                console.error(`[deliveryWorker] failed to send alert email to ${ownerEmail}:`, error.message);
            } else {
                console.log(`[deliveryWorker] alert email sent to ${ownerEmail}`);
            }
        }
        return;
    }

    const { count } = await prisma.delivery.updateMany({
        where: { id: delivery.id, ...NOT_CANCELLED },
        data: {
            status: 'pending',
            attemptCount: attemptNum,
            nextAttemptAt: new Date(Date.now() + delayMs),
        },
    });
    if (count === 0) {
        console.log(`[deliveryWorker] delivery ${delivery.id} was cancelled mid-send, no retry`);
        return;
    }
    console.log(`[deliveryWorker] delivery ${delivery.id} -> retry in ${delayMs}ms (attempt ${attemptNum})`);
}

module.exports = { handleDelivery, start };

if (require.main === module) {
    warnIfPrivateAllowed('deliveryWorker');
    start()
        .then(({ stop }) => onShutdown('deliveryWorker', async () => {
            await stop();
            await prisma.$disconnect();
        }))
        .catch((err) => {
            console.error('[deliveryWorker] failed to start:', err.message);
            process.exit(1);
        });
}
