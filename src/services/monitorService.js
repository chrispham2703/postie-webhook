const axios = require('axios');
const prisma = require('../db');
const { upsertHeartbeat, findAllHeartbeats } = require('../store/heartbeatStore');
const { sendOpsAlert } = require('../utils/email');
const { buildOpsProblemAlert, buildOpsAllClear } = require('../utils/alertEmails');

// Tells whoever runs Postie when deliveries stop (docs/DELIVERY_MONITORING.md).

const WORKERS = ['deliveryWorker', 'retryPoller', 'recoveryScan'];
const MINUTE = 60 * 1000;
const HEARTBEAT_EVERY_MS = MINUTE;
const CHECK_EVERY_MS = MINUTE;
// Three missed beats, so a deploy restart doesn't count.
const SILENT_AFTER_MS = 3 * MINUTE;
const STUCK_AFTER_MS = 10 * MINUTE;
const REMINDER_EVERY_MS = 60 * MINUTE;
const PING_TIMEOUT_MS = 5000;
const STATE_ID = 'postie';

// Never throws: a heartbeat problem must not stop the worker's real job.
async function recordHeartbeat(name, now = new Date()) {
    try {
        await upsertHeartbeat(name, now);
        return true;
    } catch (err) {
        console.error(`[monitor] heartbeat for ${name} failed:`, err.message);
        return false;
    }
}

// For deliveryWorker, which waits on the queue and has no loop of its own.
function startHeartbeat(name, intervalMs = HEARTBEAT_EVERY_MS) {
    recordHeartbeat(name);
    const timer = setInterval(() => recordHeartbeat(name), intervalMs);
    return () => clearInterval(timer);
}

// A pending delivery is stuck when it should have been tried more than 10
// minutes ago. One waiting for a later retry, or paused by the circuit
// breaker, has nextAttemptAt in the future and doesn't count.
function overdueRetry(cutoff) {
    return { status: 'pending', nextAttemptAt: { lt: cutoff } };
}

function neverPickedUp(cutoff) {
    return { status: 'pending', nextAttemptAt: null, createdAt: { lt: cutoff } };
}

function stuckWhere(now) {
    const cutoff = new Date(now.getTime() - STUCK_AFTER_MS);
    return { OR: [overdueRetry(cutoff), neverPickedUp(cutoff)] };
}

function minutesSince(date, now) {
    return Math.floor((now.getTime() - date.getTime()) / MINUTE);
}

async function findSilentWorkers(now) {
    const lastSeen = new Map((await findAllHeartbeats()).map((b) => [b.name, b.lastSeenAt]));
    const silent = [];
    for (const name of WORKERS) {
        const at = lastSeen.get(name);
        if (!at) silent.push({ name, minutes: null });
        else if (now.getTime() - at.getTime() > SILENT_AFTER_MS) silent.push({ name, minutes: minutesSince(at, now) });
    }
    return silent;
}

async function findStuck(now) {
    const stuck = await prisma.delivery.count({ where: stuckWhere(now) });
    if (stuck === 0) return { stuck, oldestStuckMin: 0 };

    const cutoff = new Date(now.getTime() - STUCK_AFTER_MS);
    const [overdue, waiting] = await Promise.all([
        prisma.delivery.findFirst({ where: overdueRetry(cutoff), orderBy: { nextAttemptAt: 'asc' }, select: { nextAttemptAt: true } }),
        prisma.delivery.findFirst({ where: neverPickedUp(cutoff), orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    const oldest = Math.min(...[overdue?.nextAttemptAt, waiting?.createdAt].filter(Boolean).map((d) => d.getTime()));
    return { stuck, oldestStuckMin: minutesSince(new Date(oldest), now) };
}

// Null when all is well.
async function findProblem(now) {
    const silent = await findSilentWorkers(now);
    const { stuck, oldestStuckMin } = await findStuck(now);
    if (silent.length === 0 && stuck === 0) return null;
    return { silent, stuck, oldestStuckMin };
}

// Which kind of problem, not how big: 12 stuck and 13 stuck are the same kind,
// so a growing count doesn't send an email every minute.
function problemKind(problem) {
    if (!problem) return null;
    const parts = problem.silent.map(({ name }) => `silent:${name}`);
    if (problem.stuck > 0) parts.push('stuck');
    return parts.join('|');
}

// The table in docs/DELIVERY_MONITORING.md §4.2.
function decide(state, kind, now) {
    const before = state?.problemKind ?? null;
    if (!before && !kind) return null;
    if (!before) return 'alert';
    if (!kind) return 'clear';
    if (before !== kind) return 'update';
    if (!state.lastSentAt || now.getTime() - state.lastSentAt.getTime() >= REMINDER_EVERY_MS) return 'reminder';
    return null;
}

async function pingHealthcheck(url = process.env.HEALTHCHECK_PING_URL) {
    if (!url) return;
    try {
        await axios.get(url, { timeout: PING_TIMEOUT_MS });
    } catch (err) {
        console.error('[monitor] healthcheck ping failed:', err.message);
    }
}

// Claims the change first, then sends. The where holds what we read, so if a
// second watchdog already moved the state on, we claim nothing and it sends.
// Throws when the email fails, after giving the state back.
async function notify({ action, state, kind, problem, now, to, stateId, send }) {
    const next = action === 'clear'
        ? { problemSince: null, problemKind: null, lastSentAt: now }
        : { problemSince: state.problemSince ?? now, problemKind: kind, lastSentAt: now };

    const { count } = await prisma.monitorState.updateMany({
        where: { id: stateId, problemKind: state.problemKind, lastSentAt: state.lastSentAt },
        data: next,
    });
    if (count === 0) return false;

    const email = action === 'clear'
        ? buildOpsAllClear(minutesSince(state.problemSince ?? now, now))
        : buildOpsProblemAlert(action, problem, minutesSince(next.problemSince, now));

    let error;
    try {
        error = (await send(to, email))?.error ?? null;
    } catch (err) {
        error = err;
    }
    if (error) {
        await prisma.monitorState.updateMany({
            where: { id: stateId, problemKind: next.problemKind, lastSentAt: now },
            data: { problemSince: state.problemSince, problemKind: state.problemKind, lastSentAt: state.lastSentAt },
        });
        throw new Error(`${action} email failed: ${error.message}`);
    }
    console.log(`[monitor] ${action} email sent`);
    return true;
}

// One check. Pings healthchecks.io only when everything here worked, so a
// broken database or a failed email also ends with an outside alert.
async function checkOnce({
    now = new Date(),
    to = process.env.OPS_ALERT_EMAIL,
    stateId = STATE_ID,
    find = findProblem,
    send = sendOpsAlert,
    ping = pingHealthcheck,
} = {}) {
    if (!to) return null;

    const problem = await find(now);
    const kind = problemKind(problem);
    // createMany with skipDuplicates, not upsert: two first-ever checks at once
    // would race on upsert's insert.
    await prisma.monitorState.createMany({ data: [{ id: stateId }], skipDuplicates: true });
    const state = await prisma.monitorState.findUnique({ where: { id: stateId } });

    const action = decide(state, kind, now);
    if (action) await notify({ action, state, kind, problem, now, to, stateId, send });
    await ping();
    return action;
}

// Runs inside recoveryScan. Returns stop(), which waits for the check in hand.
function startWatchdog({ intervalMs = CHECK_EVERY_MS, check = checkOnce, to = process.env.OPS_ALERT_EMAIL } = {}) {
    if (!to) {
        console.warn('[monitor] OPS_ALERT_EMAIL is not set, monitoring disabled');
        return async () => {};
    }
    let running = null;
    const tick = () => {
        if (running) return;
        running = check()
            .catch((err) => console.error('[monitor] check failed:', err.message))
            .finally(() => { running = null; });
    };
    tick();
    const timer = setInterval(tick, intervalMs);
    return async function stop() {
        clearInterval(timer);
        await running;
    };
}

module.exports = {
    recordHeartbeat,
    startHeartbeat,
    stuckWhere,
    findSilentWorkers,
    findProblem,
    problemKind,
    decide,
    pingHealthcheck,
    checkOnce,
    startWatchdog,
};
