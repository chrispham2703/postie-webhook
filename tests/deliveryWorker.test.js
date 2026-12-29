const crypto = require('crypto');
const http = require('http');
const axios = require('axios');
const { PrismaClient } = require('@prisma/client');

// Only retryPoller uses config/rabbitmq; handleDelivery doesn't, so the
// existing tests below are unaffected by this mock.
jest.mock('../src/config/rabbitmq', () => ({
    connect: jest.fn(),
    publish: jest.fn(),
}));

const { publish } = require('../src/config/rabbitmq');
const { handleDelivery, start } = require('../src/workers/deliveryWorker');
const { pollOnce } = require('../src/workers/retryPoller');
const { MAX_ATTEMPTS } = require('../src/utils/backoff');
const { cancelPendingDeliveries } = require('../src/services/deliveryService');

const prisma = new PrismaClient();
const HOUR_MS = 60 * 60 * 1000;

// Needs the real Postgres from docker-compose. Uses its own org/app (no User
// attached) instead of the shared seed data, so the failed_permanent path's
// email alert finds no owner and is safely skipped -- not a real Resend call.

describe('deliveryWorker retry / exhausted behavior (integration, needs docker compose up)', () => {
    let org;
    let app;
    let failingServer;
    let failingUrl;

    beforeAll(async () => {
        failingServer = http.createServer((req, res) => {
            res.writeHead(500);
            res.end();
        });
        await new Promise((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
        failingUrl = `http://127.0.0.1:${failingServer.address().port}/hook`;
        org = await prisma.organization.create({
            data: { id: `org_dwtest_${crypto.randomUUID()}`, name: 'DW Test Org', slug: `dw-test-${crypto.randomUUID()}` },
        });
        app = await prisma.application.create({
            data: { id: `app_dwtest_${crypto.randomUUID()}`, orgId: org.id, name: 'DW Test App' },
        });
    });

    afterAll(async () => {
        failingServer.closeAllConnections();
        failingServer.close();
        await prisma.organization.delete({ where: { id: org.id } }); // cascades app/endpoint/event/delivery
    });

    // The failing server is on 127.0.0.1, which the worker blocks by default.
    async function sendLocally(handle, deliveryId) {
        process.env.ALLOW_PRIVATE_ENDPOINT_URLS = 'true';
        try {
            await handle(deliveryId);
        } finally {
            delete process.env.ALLOW_PRIVATE_ENDPOINT_URLS;
        }
    }

    async function makeEndpoint(url, extra = {}) {
        const endpoint = await prisma.endpoint.create({
            data: { id: `ep_dwtest_${crypto.randomUUID()}`, appId: app.id, url, secret: 'whsec_test', filterTypes: [], ...extra },
        });
        return endpoint;
    }

    async function makeDelivery(endpointId, attemptCount, extra = {}) {
        const event = await prisma.event.create({
            data: { id: `evt_dwtest_${crypto.randomUUID()}`, appId: app.id, eventType: 'order.shipped', payload: { ok: true } },
        });
        return prisma.delivery.create({
            data: { id: `del_dwtest_${crypto.randomUUID()}`, eventId: event.id, endpointId, attemptCount, ...extra },
        });
    }

    test('a failing call on a fresh delivery records the attempt and schedules a retry', async () => {
        const endpoint = await makeEndpoint(failingUrl);
        const delivery = await makeDelivery(endpoint.id, 0);

        await sendLocally(handleDelivery, delivery.id);

        const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
        expect(attempts).toHaveLength(1);
        expect(attempts[0].statusCode).toBe(500);

        const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
        expect(fresh.status).toBe('pending');
        expect(fresh.attemptCount).toBe(1);
        // First rung of the ladder is 30s. Checking a range, not just "in the
        // future", so the 60s claim hold can't pass for a retry.
        const delayMs = fresh.nextAttemptAt.getTime() - Date.now();
        expect(delayMs).toBeGreaterThan(15 * 1000);
        expect(delayMs).toBeLessThan(45 * 1000);
    }, 15000);

    test('a failing attempt 6 waits 24h for a 7th attempt instead of giving up', async () => {
        const endpoint = await makeEndpoint(failingUrl);
        const delivery = await makeDelivery(endpoint.id, 5);

        await sendLocally(handleDelivery, delivery.id);

        const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
        expect(fresh.status).toBe('pending');
        expect(fresh.attemptCount).toBe(6);
        const delayMs = fresh.nextAttemptAt.getTime() - Date.now();
        expect(delayMs).toBeGreaterThan(23.5 * HOUR_MS);
        expect(delayMs).toBeLessThan(24.5 * HOUR_MS);
    }, 15000);

    test('a failing last attempt (the 7th) marks the delivery failed_permanent', async () => {
        const endpoint = await makeEndpoint(failingUrl);
        const delivery = await makeDelivery(endpoint.id, MAX_ATTEMPTS - 1);

        await sendLocally(handleDelivery, delivery.id);

        const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
        expect(fresh.status).toBe('failed_permanent');
        expect(fresh.attemptCount).toBe(7);
        expect(fresh.nextAttemptAt).toBeNull();
    }, 15000);

    // Same isolated-module setup as the SSRF alert test below: a fake owner and
    // a fake email sender, so no real email goes out.
    describe('alert email', () => {
        let sendEndpointFailureAlert;
        let isolatedHandleDelivery;

        beforeEach(() => {
            sendEndpointFailureAlert = jest.fn().mockResolvedValue({ error: null });
            jest.isolateModules(() => {
                jest.doMock('../src/utils/email', () => ({ sendEndpointFailureAlert }));
                jest.doMock('../src/services/applicationService', () => ({
                    findOrgOwnerEmail: jest.fn().mockResolvedValue('owner@test.invalid'),
                }));
                ({ handleDelivery: isolatedHandleDelivery } = require('../src/workers/deliveryWorker'));
            });
            jest.dontMock('../src/utils/email');
            jest.dontMock('../src/services/applicationService');
        });

        test('is not sent while a retry is still coming', async () => {
            const endpoint = await makeEndpoint(failingUrl);
            const delivery = await makeDelivery(endpoint.id, 5);

            await sendLocally(isolatedHandleDelivery, delivery.id);

            expect(sendEndpointFailureAlert).not.toHaveBeenCalled();
        }, 15000);

        test('is sent once to the owner when the last attempt fails', async () => {
            const endpoint = await makeEndpoint(failingUrl);
            const delivery = await makeDelivery(endpoint.id, MAX_ATTEMPTS - 1);

            await sendLocally(isolatedHandleDelivery, delivery.id);

            expect(sendEndpointFailureAlert).toHaveBeenCalledTimes(1);
            expect(sendEndpointFailureAlert).toHaveBeenCalledWith(expect.objectContaining({ to: 'owner@test.invalid' }));
        }, 15000);
    });

    // retryPoller re-publishes a due delivery every tick, and recoveryScan
    // re-publishes pending ones, so the queue can hold several copies of one
    // delivery. Only the copy that claims it may send.
    describe('duplicate messages', () => {
        let postSpy;

        beforeEach(() => {
            postSpy = jest.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {} });
        });

        afterEach(() => {
            postSpy.mockRestore();
        });

        test('two copies handled at the same time send it once', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook');
            const delivery = await makeDelivery(endpoint.id, 0);
            postSpy.mockImplementation(async () => {
                await new Promise((resolve) => setTimeout(resolve, 50));
                return { status: 200, data: {} };
            });

            await Promise.all([handleDelivery(delivery.id), handleDelivery(delivery.id)]);

            expect(postSpy).toHaveBeenCalledTimes(1);
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('delivered');
            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
            expect(attempts).toHaveLength(1);
        });

        test.each(['delivered', 'failed_permanent'])('a stale copy of a %s delivery is not sent again', async (status) => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook');
            const delivery = await makeDelivery(endpoint.id, 1, { status });

            await handleDelivery(delivery.id);

            expect(postSpy).not.toHaveBeenCalled();
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe(status);
        });

        test('a copy that arrives before the retry is due is not sent', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook');
            const due = new Date(Date.now() + 60 * 60 * 1000);
            const delivery = await makeDelivery(endpoint.id, 1, { nextAttemptAt: due });

            await handleDelivery(delivery.id);

            expect(postSpy).not.toHaveBeenCalled();
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.nextAttemptAt).toEqual(due);
            expect(fresh.attemptCount).toBe(1);
        });

        test('a retry that is due is sent', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook');
            const delivery = await makeDelivery(endpoint.id, 1, { nextAttemptAt: new Date(Date.now() - 1000) });

            await handleDelivery(delivery.id);

            expect(postSpy).toHaveBeenCalledTimes(1);
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('delivered');
        });

        test('while a send is in flight the delivery is held for about a minute', async () => {
            // If the worker dies mid-send, retryPoller picks it up once the hold runs out.
            const endpoint = await makeEndpoint('https://receiver.invalid/hook');
            const delivery = await makeDelivery(endpoint.id, 0);
            let heldUntil;
            postSpy.mockImplementation(async () => {
                ({ nextAttemptAt: heldUntil } = await prisma.delivery.findUnique({ where: { id: delivery.id } }));
                return { status: 200, data: {} };
            });

            const startedAt = Date.now();
            await handleDelivery(delivery.id);

            expect(heldUntil.getTime() - startedAt).toBeGreaterThan(50 * 1000);
            expect(heldUntil.getTime() - startedAt).toBeLessThan(70 * 1000);
        });

        describe('retryPoller and the hold', () => {
            afterEach(() => publish.mockClear());

            test('a delivery still inside its hold is not re-published', async () => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, 0, { nextAttemptAt: new Date(Date.now() + 60 * 1000) });

                await pollOnce();

                expect(publish.mock.calls.map(([id]) => id)).not.toContain(delivery.id);
            });

            test('a delivery whose hold ran out (worker died mid-send) is re-published and sent', async () => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, 0, { nextAttemptAt: new Date(Date.now() - 1000) });

                await pollOnce();
                expect(publish.mock.calls.map(([id]) => id)).toContain(delivery.id);

                await handleDelivery(delivery.id);
                expect(postSpy).toHaveBeenCalledTimes(1);
                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe('delivered');
            });
        });

        describe('circuit open after the claim', () => {
            test('the delivery waits until pausedUntil, not the claim hold', async () => {
                const pausedUntil = new Date(Date.now() + 5 * 60 * 1000);
                const endpoint = await makeEndpoint('https://receiver.invalid/hook', { status: 'paused', pausedUntil });
                const delivery = await makeDelivery(endpoint.id, 0);

                await handleDelivery(delivery.id);

                expect(postSpy).not.toHaveBeenCalled();
                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe('pending');
                expect(fresh.nextAttemptAt).toEqual(pausedUntil);
            });

            test('if the circuit closed in between, the hold is kept instead of being wiped', async () => {
                // Another worker's recordSuccess clears pausedUntil between
                // canCallEndpoint saying no and the re-fetch. Forced here with a
                // stubbed breaker; the endpoint row itself has no pausedUntil.
                let isolatedHandleDelivery;
                jest.isolateModules(() => {
                    jest.doMock('../src/services/circuitBreakerService', () => ({
                        canCallEndpoint: jest.fn().mockResolvedValue({ allowed: false, isProbe: false }),
                        recordFailure: jest.fn(),
                        recordSuccess: jest.fn(),
                    }));
                    ({ handleDelivery: isolatedHandleDelivery } = require('../src/workers/deliveryWorker'));
                });
                jest.dontMock('../src/services/circuitBreakerService');
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, 0);

                await expect(isolatedHandleDelivery(delivery.id)).resolves.toBeUndefined();

                expect(postSpy).not.toHaveBeenCalled();
                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe('pending');
                expect(fresh.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30 * 1000);
            });
        });
    });

    describe('slow endpoint', () => {
        let server;

        // The test receiver is on 127.0.0.1, which the worker blocks by default.
        beforeEach(() => {
            process.env.ALLOW_PRIVATE_ENDPOINT_URLS = 'true';
        });

        afterEach(() => {
            delete process.env.ALLOW_PRIVATE_ENDPOINT_URLS;
            server.closeAllConnections();
            server.close();
        });

        // axios's `timeout` only fires after 5s of silence. A receiver that
        // keeps sending a byte now and then could hold the request past the
        // 60s claim hold, and a second worker would send it again.
        test('a response that trickles in is cut off at the 5s timeout', async () => {
            server = http.createServer((req, res) => {
                res.writeHead(200);
                const timer = setInterval(() => res.write('.'), 1000);
                res.on('close', () => clearInterval(timer));
            });
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const endpoint = await makeEndpoint(`http://127.0.0.1:${server.address().port}/hook`);
            const delivery = await makeDelivery(endpoint.id, 0);

            const startedAt = Date.now();
            await handleDelivery(delivery.id);

            expect(Date.now() - startedAt).toBeLessThan(8000);
            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
            expect(attempts).toHaveLength(1);
            expect(attempts[0].statusCode).toBe(408);
            // Not axios's "canceled", which reads like a cancelled delivery on the dashboard.
            expect(attempts[0].responseBody).toBe('timeout of 5000ms exceeded');
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('pending');
            expect(fresh.attemptCount).toBe(1);
        }, 20000);
    });

    // An endpoint can point inside after it was created (DNS changed, or the
    // row predates the create-time check). The worker must not send to it.
    describe('internal addresses (SSRF)', () => {
        const servers = [];

        async function startServer(handler) {
            const server = http.createServer((req, res) => {
                server.hits += 1;
                handler(req, res);
            });
            server.hits = 0;
            servers.push(server);
            // No host: listen on every interface, so `localhost` reaches it
            // whether it resolves to ::1 or 127.0.0.1.
            await new Promise((resolve) => server.listen(0, resolve));
            return server;
        }

        function ok(req, res) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"leaked":"secret"}');
        }

        afterEach(() => {
            delete process.env.ALLOW_PRIVATE_ENDPOINT_URLS;
            for (const server of servers.splice(0)) {
                server.closeAllConnections();
                server.close();
            }
        });

        test.each([
            ['127.0.0.1', 'an IP literal, which skips the DNS lookup'],
            ['localhost', 'a name the agent resolves'],
        ])('%s (%s) is not sent to, and the delivery fails for good', async (host) => {
            const server = await startServer(ok);
            const endpoint = await makeEndpoint(`http://${host}:${server.address().port}/hook`);
            const delivery = await makeDelivery(endpoint.id, 0);

            await handleDelivery(delivery.id);

            expect(server.hits).toBe(0);
            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
            expect(attempts).toHaveLength(1);
            expect(attempts[0].statusCode).toBe(0);
            expect(attempts[0].responseBody).toBe(`blocked: ${host} resolves to a private address`);
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('failed_permanent');
            expect(fresh.attemptCount).toBe(1);
            expect(fresh.nextAttemptAt).toBeNull();
            // Still counts as a failure for the circuit breaker.
            const freshEndpoint = await prisma.endpoint.findUnique({ where: { id: endpoint.id } });
            expect(freshEndpoint.failureCount).toBe(1);
        }, 15000);

        // Most real endpoints are https. The block happens at the lookup, before
        // TLS, so the test server needs no certificate.
        test('https://localhost is blocked too', async () => {
            const endpoint = await makeEndpoint('https://localhost:9/hook');
            const delivery = await makeDelivery(endpoint.id, 0);

            await handleDelivery(delivery.id);

            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
            expect(attempts).toHaveLength(1);
            expect(attempts[0].responseBody).toBe('blocked: localhost resolves to a private address');
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('failed_permanent');
        }, 15000);

        test('the owner gets the failure email for a blocked delivery', async () => {
            const sendEndpointFailureAlert = jest.fn().mockResolvedValue({ error: null });
            let isolatedHandleDelivery;
            jest.isolateModules(() => {
                jest.doMock('../src/utils/email', () => ({ sendEndpointFailureAlert }));
                jest.doMock('../src/services/applicationService', () => ({
                    findOrgOwnerEmail: jest.fn().mockResolvedValue('owner@test.invalid'),
                }));
                ({ handleDelivery: isolatedHandleDelivery } = require('../src/workers/deliveryWorker'));
            });
            jest.dontMock('../src/utils/email');
            jest.dontMock('../src/services/applicationService');
            const url = 'http://127.0.0.1:9/hook';
            const endpoint = await makeEndpoint(url);
            const delivery = await makeDelivery(endpoint.id, 0);

            await isolatedHandleDelivery(delivery.id);

            expect(sendEndpointFailureAlert).toHaveBeenCalledWith({ to: 'owner@test.invalid', appName: app.name, endpointUrl: url });
        }, 15000);

        test('the failure that opens the circuit breaker emails the owner once, and the failed email stays quiet in the same window', async () => {
            const sendEndpointFailureAlert = jest.fn().mockResolvedValue({ error: null });
            const sendEndpointPausedAlert = jest.fn().mockResolvedValue({ error: null });
            let isolatedHandleDelivery;
            jest.isolateModules(() => {
                jest.doMock('../src/utils/email', () => ({ sendEndpointFailureAlert, sendEndpointPausedAlert }));
                jest.doMock('../src/services/applicationService', () => ({
                    findOrgOwnerEmail: jest.fn().mockResolvedValue('owner@test.invalid'),
                }));
                ({ handleDelivery: isolatedHandleDelivery } = require('../src/workers/deliveryWorker'));
            });
            jest.dontMock('../src/utils/email');
            jest.dontMock('../src/services/applicationService');
            const url = 'http://127.0.0.1:9/hook';
            // 4 failures a moment ago: this blocked delivery is the 5th, so the breaker opens.
            const endpoint = await makeEndpoint(url, { failureCount: 4, failureSince: new Date() });
            const delivery = await makeDelivery(endpoint.id, 0);

            await isolatedHandleDelivery(delivery.id);

            expect(sendEndpointPausedAlert).toHaveBeenCalledTimes(1);
            expect(sendEndpointPausedAlert).toHaveBeenCalledWith({ to: 'owner@test.invalid', appName: app.name, endpointUrl: url });
            expect(sendEndpointFailureAlert).not.toHaveBeenCalled();
        }, 15000);

        test('a host that does not resolve still gets the normal retry, not a permanent failure', async () => {
            // The worker takes dns.lookup when it loads. A real lookup would hang offline.
            const lookup = jest.spyOn(require('dns'), 'lookup').mockImplementation((host, options, callback) => {
                callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }));
            });
            let isolatedHandleDelivery;
            jest.isolateModules(() => {
                ({ handleDelivery: isolatedHandleDelivery } = require('../src/workers/deliveryWorker'));
            });
            const endpoint = await makeEndpoint('http://nothing.invalid/hook');
            const delivery = await makeDelivery(endpoint.id, 0);

            await isolatedHandleDelivery(delivery.id);
            lookup.mockRestore();

            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
            expect(attempts).toHaveLength(1);
            expect(attempts[0].statusCode).toBe(0);
            expect(attempts[0].responseBody).not.toMatch(/^blocked:/);
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('pending');
            expect(fresh.attemptCount).toBe(1);
            expect(fresh.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
        }, 15000);

        test('a redirect is not followed, and is recorded as a failed attempt', async () => {
            // Flag on so both local servers are reachable; this tests the redirect rule alone.
            process.env.ALLOW_PRIVATE_ENDPOINT_URLS = 'true';
            const target = await startServer(ok);
            const redirector = await startServer((req, res) => {
                res.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/inside` });
                res.end();
            });
            const endpoint = await makeEndpoint(`http://127.0.0.1:${redirector.address().port}/hook`);
            const delivery = await makeDelivery(endpoint.id, 0);

            await handleDelivery(delivery.id);

            expect(redirector.hits).toBe(1);
            expect(target.hits).toBe(0);
            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
            expect(attempts).toHaveLength(1);
            expect(attempts[0].statusCode).toBe(302);
            const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(fresh.status).toBe('pending');
        }, 15000);
    });

    // docs/SIGNATURE_TIMESTAMP.md: every send signs its own time, so a captured
    // request can't be replayed later.
    describe('signature', () => {
        const { verify } = require('../src/utils/signature');
        let server;
        let received;

        beforeEach(async () => {
            process.env.ALLOW_PRIVATE_ENDPOINT_URLS = 'true';
            received = [];
            server = http.createServer((req, res) => {
                let raw = '';
                req.on('data', (chunk) => { raw += chunk; });
                req.on('end', () => {
                    received.push({ headers: req.headers, body: raw });
                    res.writeHead(200);
                    res.end('ok');
                });
            });
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        });

        afterEach(() => {
            delete process.env.ALLOW_PRIVATE_ENDPOINT_URLS;
            server.closeAllConnections();
            server.close();
        });

        async function sendOne(eventExtra = {}) {
            const endpoint = await makeEndpoint(`http://127.0.0.1:${server.address().port}/hook`);
            const event = await prisma.event.create({
                data: {
                    id: `evt_dwtest_${crypto.randomUUID()}`,
                    appId: app.id,
                    eventType: 'order.shipped',
                    payload: { orderId: 123, note: 'héllo' },
                    ...eventExtra,
                },
            });
            const delivery = await prisma.delivery.create({
                data: { id: `del_dwtest_${crypto.randomUUID()}`, eventId: event.id, endpointId: endpoint.id, attemptCount: 0 },
            });
            await handleDelivery(delivery.id);
            expect(received).toHaveLength(1);
            return { endpoint, event, request: received[0] };
        }

        test('the receiver can verify the raw body it got, and t is the send time', async () => {
            const { endpoint, event, request } = await sendOne();

            const header = request.headers['x-postie-signature'];
            expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
            const t = Number(header.match(/^t=(\d+)/)[1]);
            expect(Math.abs(Math.floor(Date.now() / 1000) - t)).toBeLessThanOrEqual(5);
            expect(request.headers['x-postie-event-id']).toBe(event.id);
            expect(verify({ header, body: request.body, eventId: event.id, secret: endpoint.secret })).toEqual({ ok: true });
        }, 15000);

        test('the same request replayed 6 minutes later is rejected as too old', async () => {
            const { endpoint, event, request } = await sendOne();
            const header = request.headers['x-postie-signature'];
            const sixMinutesLater = Math.floor(Date.now() / 1000) + 6 * 60;

            expect(verify({ header, body: request.body, eventId: event.id, secret: endpoint.secret, now: sixMinutesLater }))
                .toEqual({ ok: false, reason: 'timestamp too old' });
        }, 15000);

        test('a retry of an hour-old event is signed with now, not the event time', async () => {
            const { endpoint, event, request } = await sendOne({ createdAt: new Date(Date.now() - 60 * 60 * 1000) });
            const header = request.headers['x-postie-signature'];

            expect(verify({ header, body: request.body, eventId: event.id, secret: endpoint.secret })).toEqual({ ok: true });
        }, 15000);
    });

    describe('disabled endpoint', () => {
        let postSpy;

        // Mocked 200 so nothing hits the network -- and so that, if the worker
        // does call a disabled endpoint, the delivery visibly ends up 'delivered'.
        beforeEach(() => {
            postSpy = jest.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {} });
        });

        afterEach(() => {
            postSpy.mockRestore();
            publish.mockClear();
        });

        async function expectCancelled(deliveryId, attemptCount) {
            const fresh = await prisma.delivery.findUnique({ where: { id: deliveryId } });
            expect(fresh.status).toBe('cancelled');
            expect(fresh.nextAttemptAt).toBeNull();
            expect(fresh.attemptCount).toBe(attemptCount);

            const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId } });
            expect(attempts).toHaveLength(0);
        }

        test('a fresh delivery is cancelled without calling the endpoint', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook', { disabled: true });
            const delivery = await makeDelivery(endpoint.id, 0);

            await handleDelivery(delivery.id);

            expect(postSpy).not.toHaveBeenCalled();
            await expectCancelled(delivery.id, 0);
        });

        test('a pending retry picked up by the poller is cancelled without calling the endpoint', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook', { disabled: true });
            const delivery = await makeDelivery(endpoint.id, 2, {
                status: 'pending',
                nextAttemptAt: new Date(Date.now() - 1000),
            });

            // pollOnce publishes every due delivery in the DB; we only act on ours.
            await pollOnce();
            const publishedIds = publish.mock.calls.map(([id]) => id);
            expect(publishedIds).toContain(delivery.id);

            await handleDelivery(delivery.id);

            expect(postSpy).not.toHaveBeenCalled();
            await expectCancelled(delivery.id, 2);
        });

        test('re-enabling the endpoint does not resend a cancelled delivery', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook', { disabled: true });
            const delivery = await makeDelivery(endpoint.id, 0);

            await handleDelivery(delivery.id);
            await expectCancelled(delivery.id, 0);

            await prisma.endpoint.update({ where: { id: endpoint.id }, data: { disabled: false } });

            // e.g. a stale duplicate message for the same deliveryId
            await handleDelivery(delivery.id);

            expect(postSpy).not.toHaveBeenCalled();
            await expectCancelled(delivery.id, 0);

            await pollOnce();
            const publishedIds = publish.mock.calls.map(([id]) => id);
            expect(publishedIds).not.toContain(delivery.id);
        });

        test('a disabled endpoint with an open circuit cancels instead of waiting for pausedUntil', async () => {
            const pausedUntil = new Date(Date.now() + 5 * 60 * 1000);
            const failureSince = new Date(Date.now() - 30 * 1000);
            const endpoint = await makeEndpoint('https://receiver.invalid/hook', {
                disabled: true,
                status: 'paused',
                pausedUntil,
                failureCount: 5,
                failureSince,
            });
            const delivery = await makeDelivery(endpoint.id, 1, {
                status: 'pending',
                nextAttemptAt: new Date(Date.now() - 1000),
            });

            await handleDelivery(delivery.id);

            expect(postSpy).not.toHaveBeenCalled();
            await expectCancelled(delivery.id, 1);

            const freshEndpoint = await prisma.endpoint.findUnique({ where: { id: endpoint.id } });
            expect(freshEndpoint.status).toBe('paused');
            expect(freshEndpoint.pausedUntil.getTime()).toBe(pausedUntil.getTime());
            expect(freshEndpoint.failureCount).toBe(5);
            expect(freshEndpoint.failureSince.getTime()).toBe(failureSince.getTime());
        });

        test('a cancelled delivery and its event are kept, not deleted', async () => {
            const endpoint = await makeEndpoint('https://receiver.invalid/hook', { disabled: true });
            const delivery = await makeDelivery(endpoint.id, 0);

            await handleDelivery(delivery.id);

            const freshDelivery = await prisma.delivery.findUnique({ where: { id: delivery.id } });
            expect(freshDelivery).not.toBeNull();
            expect(freshDelivery.status).toBe('cancelled');
            const freshEvent = await prisma.event.findUnique({ where: { id: delivery.eventId } });
            expect(freshEvent).not.toBeNull();
        });

        // a stale duplicate message for a finished delivery must not relabel it
        test.each([['delivered'], ['failed_permanent']])(
            'a %s delivery keeps its status when a duplicate message arrives after disabling',
            async (status) => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook', { disabled: true });
                const delivery = await makeDelivery(endpoint.id, 1, { status });

                await handleDelivery(delivery.id);

                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe(status);
                expect(postSpy).not.toHaveBeenCalled();
            }
        );

        describe('disabled while the send is in flight', () => {
            // The worker has already passed its disabled check; the endpoint is
            // disabled (and its pending deliveries cancelled) during the HTTP call.
            function disableDuringSend(endpointId, statusCode) {
                postSpy.mockImplementation(async () => {
                    await prisma.endpoint.update({ where: { id: endpointId }, data: { disabled: true } });
                    await cancelPendingDeliveries(endpointId);
                    return { status: statusCode, data: {} };
                });
            }

            test('a failed send stays cancelled instead of being scheduled for a retry', async () => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, 0);
                disableDuringSend(endpoint.id, 500);

                await handleDelivery(delivery.id);

                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe('cancelled');
                expect(fresh.nextAttemptAt).toBeNull();
                // the attempt really happened, so it is still recorded
                const attempts = await prisma.deliveryAttempt.findMany({ where: { deliveryId: delivery.id } });
                expect(attempts).toHaveLength(1);
            });

            test('a failed last attempt stays cancelled instead of becoming failed_permanent', async () => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, MAX_ATTEMPTS - 1);
                disableDuringSend(endpoint.id, 500);

                await handleDelivery(delivery.id);

                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe('cancelled');
                expect(fresh.nextAttemptAt).toBeNull();
            });

            test('re-enabling after a cancelled in-flight failure does not resend it', async () => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, 0);
                disableDuringSend(endpoint.id, 500);
                await handleDelivery(delivery.id);

                await prisma.endpoint.update({ where: { id: endpoint.id }, data: { disabled: false } });
                await prisma.delivery.update({ where: { id: delivery.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
                publish.mockClear();
                await pollOnce();

                expect(publish.mock.calls.map(([id]) => id)).not.toContain(delivery.id);
            });

            test('a successful send is still recorded as delivered', async () => {
                const endpoint = await makeEndpoint('https://receiver.invalid/hook');
                const delivery = await makeDelivery(endpoint.id, 0);
                disableDuringSend(endpoint.id, 200);

                await handleDelivery(delivery.id);

                const fresh = await prisma.delivery.findUnique({ where: { id: delivery.id } });
                expect(fresh.status).toBe('delivered');
            });
        });
    });
});

// docs/WORKER_RECONNECT.md: on any RabbitMQ drop the worker finishes what it
// has in hand, then exits so Railway restarts it. No broker or DB needed here.
describe('deliveryWorker connection loss', () => {
    const { EventEmitter } = require('events');

    function fakeBroker() {
        const channel = new EventEmitter();
        channel.assertQueue = jest.fn().mockResolvedValue({});
        channel.prefetch = jest.fn().mockResolvedValue({});
        channel.ack = jest.fn();
        channel.nack = jest.fn();
        channel.consume = jest.fn(async (queue, onMessage) => {
            channel.deliver = onMessage;
            return { consumerTag: 'ctag_1' };
        });
        channel.cancel = jest.fn().mockResolvedValue({});
        const connection = new EventEmitter();
        connection.createChannel = jest.fn().mockResolvedValue(channel);
        connection.close = jest.fn(async () => { connection.emit('close'); });
        const connect = jest.fn().mockResolvedValue(connection);
        return { connect, connection, channel };
    }

    const message = (body) => ({ content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    async function waitFor(check, timeoutMs = 1000) {
        const deadline = Date.now() + timeoutMs;
        while (!check()) {
            if (Date.now() > deadline) throw new Error('waitFor timed out');
            await sleep(5);
        }
    }

    const originalUrl = process.env.RABBITMQ_URL;
    let consoleSpies;

    beforeEach(() => {
        process.env.RABBITMQ_URL = 'amqp://user:pass@localhost:5672';
        consoleSpies = ['log', 'error'].map((name) => jest.spyOn(console, name).mockImplementation(() => {}));
    });

    afterEach(() => {
        process.env.RABBITMQ_URL = originalUrl;
        consoleSpies.forEach((spy) => spy.mockRestore());
    });

    async function startWorker(options = {}) {
        const broker = fakeBroker();
        const exit = jest.fn();
        const { stop } = await start({ connect: broker.connect, handle: jest.fn().mockResolvedValue(), exit, drainTimeoutMs: 50, ...options });
        return { ...broker, exit, stop };
    }

    test('connection close exits with code 1', async () => {
        const { connection, exit } = await startWorker();

        connection.emit('close');

        await waitFor(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(1);
    });

    test('connection error followed by close exits only once', async () => {
        const { connection, exit } = await startWorker();

        connection.emit('error', new Error('heartbeat timeout'));
        connection.emit('close');

        await waitFor(() => exit.mock.calls.length > 0);
        await sleep(100);
        expect(exit).toHaveBeenCalledTimes(1);
    });

    test('channel close with the connection still up exits', async () => {
        const { channel, exit } = await startWorker();

        channel.emit('close');

        await waitFor(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(1);
    });

    test('broker cancelling the consumer exits', async () => {
        const { channel, exit } = await startWorker();

        channel.deliver(null);

        await waitFor(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(1);
    });

    test('waits for an in-flight delivery to finish before exiting', async () => {
        let finish;
        const handle = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
        const { connection, channel, exit } = await startWorker({ handle, drainTimeoutMs: 1000 });

        channel.deliver(message({ deliveryId: 'del_1' }));
        connection.emit('close');
        await sleep(50);
        expect(exit).not.toHaveBeenCalled();

        finish();
        await waitFor(() => exit.mock.calls.length > 0);
        expect(handle).toHaveBeenCalledWith('del_1');
    });

    test('exits after the drain cap when a delivery hangs', async () => {
        const handle = jest.fn(() => new Promise(() => {}));
        const { connection, channel, exit } = await startWorker({ handle, drainTimeoutMs: 50 });

        channel.deliver(message({ deliveryId: 'del_hangs' }));
        connection.emit('close');

        await waitFor(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(1);
    });

    test('an ack on a dead channel does not crash the drain', async () => {
        let finish;
        const handle = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
        const { connection, channel, exit } = await startWorker({ handle, drainTimeoutMs: 1000 });
        channel.ack.mockImplementation(() => { throw new Error('Channel closed'); });
        channel.nack.mockImplementation(() => { throw new Error('Channel closed'); });

        channel.deliver(message({ deliveryId: 'del_1' }));
        connection.emit('close');
        finish();

        await waitFor(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(1);
    });

    test('a message that is not valid JSON is nacked and the worker keeps going', async () => {
        const { channel, exit } = await startWorker();
        const bad = message('not json');

        channel.deliver(bad);

        await waitFor(() => channel.nack.mock.calls.length > 0);
        expect(channel.nack).toHaveBeenCalledWith(bad, false, false);
        expect(exit).not.toHaveBeenCalled();
    });

    test('takes at most 10 messages at a time', async () => {
        const { channel } = await startWorker();

        expect(channel.prefetch).toHaveBeenCalledWith(10);
    });

    // docs/GRACEFUL_SHUTDOWN.md: a deploy's SIGTERM calls stop().
    test('stop waits for an in-flight delivery, then closes the connection', async () => {
        let finish;
        const handle = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
        const { connection, channel, stop } = await startWorker({ handle, drainTimeoutMs: 1000 });
        const msg = message({ deliveryId: 'del_1' });

        channel.deliver(msg);
        let stopped = false;
        const stopping = stop().then(() => { stopped = true; });
        await sleep(50);
        expect(stopped).toBe(false);
        expect(connection.close).not.toHaveBeenCalled();

        finish();
        await stopping;
        expect(channel.ack).toHaveBeenCalledWith(msg);
        expect(connection.close).toHaveBeenCalledTimes(1);
    });

    test('stop leaves a message that arrives after it unhandled, and does not exit itself', async () => {
        const handle = jest.fn().mockResolvedValue();
        const { channel, exit, stop } = await startWorker({ handle });

        const stopping = stop();
        channel.deliver(message({ deliveryId: 'del_late' }));
        await stopping;

        expect(handle).not.toHaveBeenCalled();
        expect(channel.ack).not.toHaveBeenCalled();
        expect(channel.nack).not.toHaveBeenCalled();
        // That close is ours, not a lost connection: onShutdown picks the exit code.
        expect(exit).not.toHaveBeenCalled();
    });

    test('stop tells the broker to stop sending new messages', async () => {
        const { channel, stop } = await startWorker();

        await stop();

        expect(channel.cancel).toHaveBeenCalledWith('ctag_1');
    });

    test('a SIGTERM during a connection-loss drain still waits for the send in progress', async () => {
        let finish;
        const handle = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
        const { connection, channel, exit, stop } = await startWorker({ handle, drainTimeoutMs: 1000 });

        channel.deliver(message({ deliveryId: 'del_1' }));
        connection.emit('close');
        let stopped = false;
        const stopping = stop().then(() => { stopped = true; });
        await sleep(50);
        expect(stopped).toBe(false);

        finish();
        await stopping;
        await sleep(10);
        // onShutdown owns the exit once stop() has been called.
        expect(exit).not.toHaveBeenCalled();
    });

    test('connects with a 15 second heartbeat', async () => {
        const { connect } = await startWorker();

        const url = new URL(connect.mock.calls[0][0]);
        expect(url.searchParams.get('heartbeat')).toBe('15');
    });
});
