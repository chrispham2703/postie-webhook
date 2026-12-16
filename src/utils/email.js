const { Resend } = require('resend');
const { buildFailedAlert, buildPausedAlert } = require('./alertEmails');

// Made on the first send, not when this file loads. new Resend() throws without
// a key, and services that never send email (retryPoller) still load this file
// through monitorService. Loading it once crashed retryPoller on Railway.
let resend = null;
function client() {
    if (!resend) resend = new Resend(process.env.RESEND_API_KEY);
    return resend;
}

// Must be an address on a domain verified in Resend. Resend's own test sender
// only delivers to the Resend account's owner, so customers got nothing.
const FROM = process.env.ALERT_FROM || 'no-reply@postiehooks.dev';

function send(to, { subject, html }) {
    return client().emails.send({ from: FROM, to, subject, html });
}

async function sendEndpointFailureAlert({ to, appName, endpointUrl }) {
    return send(to, buildFailedAlert({ appName, endpointUrl }));
}

async function sendEndpointPausedAlert({ to, appName, endpointUrl }) {
    return send(to, buildPausedAlert({ appName, endpointUrl }));
}

// To whoever runs Postie (docs/DELIVERY_MONITORING.md).
async function sendOpsAlert(to, email) {
    return send(to, email);
}

module.exports = { sendEndpointFailureAlert, sendEndpointPausedAlert, sendOpsAlert };
