const prisma = require('../db');
const { sendEndpointFailureAlert, sendEndpointPausedAlert } = require('../utils/email');
const { findOrgOwnerEmail } = require('./applicationService');

// One email per endpoint per window, however many deliveries fail. Without it,
// an endpoint that dies with 200 deliveries in flight sends 200 emails.
const ALERT_WINDOW_MS = 60 * 60 * 1000;

const SENDERS = {
    failed: (args) => sendEndpointFailureAlert(args),
    paused: (args) => sendEndpointPausedAlert(args),
};

// One conditional UPDATE decides who sends: only the caller whose update
// changes a row gets true, so two workers failing at once send one email.
async function claimAlert(endpointId, now) {
    const { count } = await prisma.endpoint.updateMany({
        where: {
            id: endpointId,
            OR: [{ lastAlertAt: null }, { lastAlertAt: { lt: new Date(now.getTime() - ALERT_WINDOW_MS) } }],
        },
        data: { lastAlertAt: now },
    });
    return count === 1;
}

// Gives the claim back when the email did not go out, so one failed send
// doesn't silence the endpoint for the rest of the window.
async function releaseAlert(endpointId, now, previous) {
    await prisma.endpoint.updateMany({
        where: { id: endpointId, lastAlertAt: now },
        data: { lastAlertAt: previous },
    });
}

// kind: 'failed' (a delivery ran out of attempts) or 'paused' (the circuit
// breaker just opened). Never throws: an email problem must not change what
// happens to the delivery. Returns true when an email was sent.
async function alertOwner(endpoint, kind, now = new Date()) {
    try {
        const ownerEmail = await findOrgOwnerEmail(endpoint.appId);
        if (!ownerEmail) return false;

        const current = await prisma.endpoint.findUnique({
            where: { id: endpoint.id },
            select: { lastAlertAt: true },
        });
        const previous = current?.lastAlertAt ?? null;
        if (!(await claimAlert(endpoint.id, now))) return false;

        let error = null;
        try {
            const result = await SENDERS[kind]({
                to: ownerEmail,
                appName: endpoint.app.name,
                endpointUrl: endpoint.url,
            });
            error = result?.error ?? null;
        } catch (err) {
            error = err;
        }

        if (error) {
            await releaseAlert(endpoint.id, now, previous);
            console.error(`[alert] ${kind} email to ${ownerEmail} failed:`, error.message);
            return false;
        }
        console.log(`[alert] ${kind} email sent to ${ownerEmail}`);
        return true;
    } catch (err) {
        console.error(`[alert] ${kind} alert for endpoint ${endpoint.id} failed:`, err.message);
        return false;
    }
}

module.exports = { alertOwner, ALERT_WINDOW_MS };
