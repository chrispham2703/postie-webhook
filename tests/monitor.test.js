const crypto = require('crypto');

jest.mock('../src/utils/email', () => ({ sendOpsAlert: jest.fn() }));

const prisma = require('../src/db');
const {
    recordHeartbeat,
    stuckWhere,
    findSilentWorkers,
    problemKind,
    decide,
    checkOnce,
    startWatchdog,
} = require('../src/services/monitorService');
const { buildOpsProblemAlert } = require('../src/utils/alertEmails');

const MINUTE = 60 * 1000;
const minutesAgo = (now, n) => new Date(now.getTime() - n * MINUTE);

// Needs the real Postgres from docker-compose and the seeded app_test_1/ep_test_1.
describe('stuck deliveries (integration)', () => {
    const eventIds = [];
    const deliveryIds = [];

    afterEach(async () => {
        await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
        eventIds.length = 0;
        deliveryIds.length = 0;
    });

    async function makeDelivery(data) {
        const event = await prisma.event.create({
            data: { id: `evt_montest_${crypto.randomUUID()}`, appId: 'app_test_1', eventType: 'booking.created', payload: {} },
        });
        eventIds.push(event.id);
        const delivery = await prisma.delivery.create({
            data: { id: `dlv_montest_${crypto.randomUUID()}`, eventId: event.id, endpointId: 'ep_test_1', ...data },
        });
        deliveryIds.push(delivery.id);
        return delivery;
    }

    // Scoped to this test's rows, so a leftover pending row in postie_test
    // can't change the count (docs/BACKLOG.md, the retryPoller lesson).
    async function countStuck(now, ids) {
        return prisma.delivery.count({ where: { AND: [stuckWhere(now), { id: { in: ids } }] } });
    }

    test('a new delivery the worker never picked up is stuck after 10 minutes, not before', async () => {
        const now = new Date();
        const old = await makeDelivery({ status: 'pending', createdAt: minutesAgo(now, 11) });
        const young = await makeDelivery({ status: 'pending', createdAt: minutesAgo(now, 9) });

        expect(await countStuck(now, [old.id])).toBe(1);
        expect(await countStuck(now, [young.id])).toBe(0);
    });

    test('a retry that was due more than 10 minutes ago is stuck', async () => {
        const now = new Date();
        const overdue = await makeDelivery({ status: 'pending', createdAt: minutesAgo(now, 120), nextAttemptAt: minutesAgo(now, 11) });
        const justDue = await makeDelivery({ status: 'pending', createdAt: minutesAgo(now, 120), nextAttemptAt: minutesAgo(now, 9) });

        expect(await countStuck(now, [overdue.id])).toBe(1);
        expect(await countStuck(now, [justDue.id])).toBe(0);
    });

    test('a delivery waiting for a later retry or a circuit-breaker pause is not stuck, however old', async () => {
        const now = new Date();
        const waiting = await makeDelivery({ status: 'pending', createdAt: minutesAgo(now, 600), nextAttemptAt: new Date(now.getTime() + 60 * MINUTE) });

        expect(await countStuck(now, [waiting.id])).toBe(0);
    });

    test('delivered, failed_permanent and cancelled deliveries are never stuck', async () => {
        const now = new Date();
        const ids = [];
        for (const status of ['delivered', 'failed_permanent', 'cancelled']) {
            ids.push((await makeDelivery({ status, createdAt: minutesAgo(now, 600) })).id);
        }

        expect(await countStuck(now, ids)).toBe(0);
    });
});

describe('silent workers (integration)', () => {
    test('a heartbeat older than 3 minutes, or none at all, means silent', async () => {
        const now = new Date();
        await prisma.workerHeartbeat.upsert({
            where: { name: 'retryPoller' },
            create: { name: 'retryPoller', lastSeenAt: minutesAgo(now, 4) },
            update: { lastSeenAt: minutesAgo(now, 4) },
        });
        await prisma.workerHeartbeat.upsert({
            where: { name: 'recoveryScan' },
            create: { name: 'recoveryScan', lastSeenAt: minutesAgo(now, 2) },
            update: { lastSeenAt: minutesAgo(now, 2) },
        });
        await prisma.workerHeartbeat.deleteMany({ where: { name: 'deliveryWorker' } });

        const silent = await findSilentWorkers(now);

        expect(silent).toEqual([
            { name: 'deliveryWorker', minutes: null },
            { name: 'retryPoller', minutes: 4 },
        ]);
    });

    test('a failed heartbeat write is logged, not thrown, so the worker carries on', async () => {
        const spy = jest.spyOn(prisma.workerHeartbeat, 'upsert').mockRejectedValue(new Error('db down'));
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(recordHeartbeat('retryPoller')).resolves.toBe(false);

        spy.mockRestore();
        console.error.mockRestore();
    });
});

describe('decide', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    const kind = 'silent:deliveryWorker';

    test.each([
        ['all well, still well', null, null, null],
        ['all well, now a problem', null, kind, 'alert'],
        ['a problem, now all well', kind, null, 'clear'],
        ['a problem, now a different kind', kind, `${kind}|stuck`, 'update'],
        ['the same problem, emailed a minute ago', kind, kind, null],
    ])('%s', (_, before, current, expected) => {
        const state = { problemKind: before, lastSentAt: before ? minutesAgo(now, 1) : null };
        expect(decide(state, current, now)).toBe(expected);
    });

    test('the same problem an hour after the last email sends a reminder', () => {
        const state = { problemKind: kind, lastSentAt: minutesAgo(now, 60) };
        expect(decide(state, kind, now)).toBe('reminder');
    });

    test('a growing stuck count is the same kind of problem', () => {
        const a = problemKind({ silent: [], stuck: 12, oldestStuckMin: 14 });
        const b = problemKind({ silent: [], stuck: 13, oldestStuckMin: 15 });
        expect(a).toBe(b);
    });
});

describe('checkOnce (integration, state in postie_test)', () => {
    const stateIds = [];
    const workerDown = { silent: [{ name: 'deliveryWorker', minutes: 4 }], stuck: 0, oldestStuckMin: 0 };
    const workerDownAndStuck = { silent: [{ name: 'deliveryWorker', minutes: 14 }], stuck: 3, oldestStuckMin: 12 };

    beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
    afterEach(async () => {
        console.log.mockRestore();
        await prisma.monitorState.deleteMany({ where: { id: { in: stateIds } } });
        stateIds.length = 0;
    });

    function setup() {
        const stateId = `test_${crypto.randomUUID()}`;
        stateIds.push(stateId);
        const send = jest.fn().mockResolvedValue({ data: { id: 'email_1' }, error: null });
        const ping = jest.fn().mockResolvedValue();
        const run = (now, problem, overrides = {}) => checkOnce({
            now, to: 'owner@example.com', stateId, find: async () => problem, send, ping, ...overrides,
        });
        return { stateId, send, ping, run };
    }

    test('a new problem emails once, then stays quiet while it lasts', async () => {
        const { send, run } = setup();
        const t0 = new Date('2026-12-16T10:00:00Z');

        expect(await run(t0, workerDown)).toBe('alert');
        expect(await run(new Date(t0.getTime() + MINUTE), workerDown)).toBe(null);

        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][1].subject).toBe('Postie: deliveries are not going out');
    });

    test('a different kind of problem sends an update, and recovery sends the all clear with how long it lasted', async () => {
        const { send, run } = setup();
        const t0 = new Date('2026-12-16T10:00:00Z');

        await run(t0, workerDown);
        expect(await run(new Date(t0.getTime() + 10 * MINUTE), workerDownAndStuck)).toBe('update');
        expect(await run(new Date(t0.getTime() + 23 * MINUTE), null)).toBe('clear');

        expect(send).toHaveBeenCalledTimes(3);
        expect(send.mock.calls[2][1].subject).toBe('Postie: all clear (problem lasted 23 min)');
    });

    test('when the email fails, nothing is saved and the next check sends it again', async () => {
        const { stateId, send, ping, run } = setup();
        const t0 = new Date('2026-12-16T10:00:00Z');
        send.mockResolvedValueOnce({ data: null, error: new Error('Resend is down') });

        await expect(run(t0, workerDown)).rejects.toThrow('alert email failed');
        expect(ping).not.toHaveBeenCalled();
        const state = await prisma.monitorState.findUnique({ where: { id: stateId } });
        expect(state.problemKind).toBeNull();

        expect(await run(new Date(t0.getTime() + MINUTE), workerDown)).toBe('alert');
        expect(send).toHaveBeenCalledTimes(2);
    });

    test('pings healthchecks.io after a good check, never after a failed one', async () => {
        const { ping, run } = setup();
        const t0 = new Date('2026-12-16T10:00:00Z');

        await run(t0, null);
        expect(ping).toHaveBeenCalledTimes(1);

        await expect(run(t0, null, { find: async () => { throw new Error('db down'); } })).rejects.toThrow('db down');
        expect(ping).toHaveBeenCalledTimes(1);
    });

    test('two checks at the same moment send one email', async () => {
        const { send, run } = setup();
        const t0 = new Date('2026-12-16T10:00:00Z');

        await Promise.all([run(t0, workerDown), run(t0, workerDown)]);

        expect(send).toHaveBeenCalledTimes(1);
    });

    test('without OPS_ALERT_EMAIL nothing runs and nothing is sent', async () => {
        const { send, run } = setup();
        const find = jest.fn();

        expect(await run(new Date(), workerDown, { to: undefined, find })).toBe(null);
        expect(find).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();

        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const check = jest.fn();
        const stop = startWatchdog({ to: undefined, check });
        await stop();
        expect(check).not.toHaveBeenCalled();
        console.warn.mockRestore();
    });
});

describe('ops alert email', () => {
    test('says what is wrong with counts and worker names only', () => {
        const email = buildOpsProblemAlert('alert', {
            silent: [{ name: 'deliveryWorker', minutes: 4 }, { name: 'retryPoller', minutes: null }],
            stuck: 12,
            oldestStuckMin: 14,
        }, 0);

        expect(email.html).toContain('deliveryWorker: no heartbeat for 4 min');
        expect(email.html).toContain('retryPoller: no heartbeat yet');
        expect(email.html).toContain('12 deliveries stuck, oldest 14 min');
        expect(email.html).not.toMatch(/https?:|ep_|evt_|dlv_/);
    });
});
