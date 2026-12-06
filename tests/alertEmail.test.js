const crypto = require('crypto');
const { PrismaClient } = require('@prisma/client');
const { escapeHtml, buildFailedAlert, buildPausedAlert } = require('../src/utils/alertEmails');

const prisma = new PrismaClient();
const HOUR_MS = 60 * 60 * 1000;

describe('alert email wording', () => {
    test('escapeHtml neutralises tags, quotes and ampersands', () => {
        expect(escapeHtml('<b>"a" & \'b\'</b>')).toBe('&lt;b&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/b&gt;');
    });

    test('an app named like a tag does not put a raw tag in the body', () => {
        const { html } = buildFailedAlert({ appName: '<img src=x onerror=alert(1)>', endpointUrl: 'https://x.test/?a=1&b=2' });
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img');
        expect(html).toContain('a=1&amp;b=2');
    });

    test('the paused email says it paused and what happens next', () => {
        const { subject, html } = buildPausedAlert({ appName: 'Shop', endpointUrl: 'https://x.test' });
        expect(subject).toContain('paused');
        expect(html).toContain('5 minutes');
    });
});

// Needs the real Postgres from docker-compose. The email module and the owner
// lookup are replaced, so no real email goes out. Own org/app, like the worker tests.
describe('alertOwner (integration, needs docker compose up)', () => {
    let org;
    let app;

    beforeAll(async () => {
        org = await prisma.organization.create({
            data: { id: `org_altest_${crypto.randomUUID()}`, name: 'Alert Test Org', slug: `al-test-${crypto.randomUUID()}` },
        });
        app = await prisma.application.create({
            data: { id: `app_altest_${crypto.randomUUID()}`, orgId: org.id, name: 'Alert Test App' },
        });
    });

    afterAll(async () => {
        await prisma.organization.delete({ where: { id: org.id } });
        await prisma.$disconnect();
    });

    async function makeEndpoint(extra = {}) {
        const endpoint = await prisma.endpoint.create({
            data: { id: `ep_altest_${crypto.randomUUID()}`, appId: app.id, url: 'https://alert.test/hook', secret: 'whsec_test', filterTypes: [], ...extra },
        });
        return { ...endpoint, app };
    }

    // A fresh copy of the service wired to fake senders and the shared Prisma client.
    function loadService({ failed, paused, ownerEmail = 'owner@test.invalid' }) {
        let service;
        jest.isolateModules(() => {
            jest.doMock('../src/db', () => prisma);
            jest.doMock('../src/utils/email', () => ({ sendEndpointFailureAlert: failed, sendEndpointPausedAlert: paused }));
            jest.doMock('../src/services/applicationService', () => ({
                findOrgOwnerEmail: jest.fn().mockResolvedValue(ownerEmail),
            }));
            service = require('../src/services/alertService');
        });
        jest.dontMock('../src/db');
        jest.dontMock('../src/utils/email');
        jest.dontMock('../src/services/applicationService');
        return service;
    }

    const lastAlertAt = async (id) => (await prisma.endpoint.findUnique({ where: { id } })).lastAlertAt;

    test('the first alert sends one email and records the time', async () => {
        const failed = jest.fn().mockResolvedValue({ error: null });
        const { alertOwner } = loadService({ failed, paused: jest.fn() });
        const endpoint = await makeEndpoint();

        const sent = await alertOwner(endpoint, 'failed');

        expect(sent).toBe(true);
        expect(failed).toHaveBeenCalledTimes(1);
        expect(failed).toHaveBeenCalledWith({ to: 'owner@test.invalid', appName: 'Alert Test App', endpointUrl: 'https://alert.test/hook' });
        expect(await lastAlertAt(endpoint.id)).not.toBeNull();
    });

    test('a second alert inside the window sends nothing', async () => {
        const failed = jest.fn().mockResolvedValue({ error: null });
        const { alertOwner } = loadService({ failed, paused: jest.fn() });
        const endpoint = await makeEndpoint();

        await alertOwner(endpoint, 'failed');
        const second = await alertOwner(endpoint, 'failed');

        expect(second).toBe(false);
        expect(failed).toHaveBeenCalledTimes(1);
    });

    test('an alert after the window sends again', async () => {
        const failed = jest.fn().mockResolvedValue({ error: null });
        const { alertOwner } = loadService({ failed, paused: jest.fn() });
        const endpoint = await makeEndpoint({ lastAlertAt: new Date(Date.now() - 2 * HOUR_MS) });

        const sent = await alertOwner(endpoint, 'failed');

        expect(sent).toBe(true);
        expect(failed).toHaveBeenCalledTimes(1);
    });

    test('200 failures at once send one email', async () => {
        const failed = jest.fn().mockResolvedValue({ error: null });
        const { alertOwner } = loadService({ failed, paused: jest.fn() });
        const endpoint = await makeEndpoint();

        await Promise.all(Array.from({ length: 20 }, () => alertOwner(endpoint, 'failed')));

        expect(failed).toHaveBeenCalledTimes(1);
    });

    test('a paused alert and a failed alert inside one window send one email in total', async () => {
        const failed = jest.fn().mockResolvedValue({ error: null });
        const paused = jest.fn().mockResolvedValue({ error: null });
        const { alertOwner } = loadService({ failed, paused });
        const endpoint = await makeEndpoint();

        await alertOwner(endpoint, 'paused');
        await alertOwner(endpoint, 'failed');

        expect(paused).toHaveBeenCalledTimes(1);
        expect(failed).not.toHaveBeenCalled();
    });

    test('when Resend returns an error the claim is given back, so the next failure tries again', async () => {
        const failed = jest.fn().mockResolvedValueOnce({ error: new Error('domain not verified') }).mockResolvedValue({ error: null });
        const { alertOwner } = loadService({ failed, paused: jest.fn() });
        const endpoint = await makeEndpoint();
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const first = await alertOwner(endpoint, 'failed');
        expect(first).toBe(false);
        expect(await lastAlertAt(endpoint.id)).toBeNull();

        const second = await alertOwner(endpoint, 'failed');
        expect(second).toBe(true);
        errSpy.mockRestore();
    });

    test('when the email call throws, nothing is thrown out and the claim is given back', async () => {
        const failed = jest.fn().mockRejectedValue(new Error('network down'));
        const { alertOwner } = loadService({ failed, paused: jest.fn() });
        const endpoint = await makeEndpoint();
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(alertOwner(endpoint, 'failed')).resolves.toBe(false);
        expect(await lastAlertAt(endpoint.id)).toBeNull();
        errSpy.mockRestore();
    });

    test('an org with no owner email sends nothing and keeps the claim free', async () => {
        const failed = jest.fn();
        const { alertOwner } = loadService({ failed, paused: jest.fn(), ownerEmail: null });
        const endpoint = await makeEndpoint();

        await expect(alertOwner(endpoint, 'failed')).resolves.toBe(false);
        expect(failed).not.toHaveBeenCalled();
        expect(await lastAlertAt(endpoint.id)).toBeNull();
    });
});
