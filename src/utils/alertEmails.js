// The wording and HTML of Postie's alert emails. No Resend import here, so
// these are easy to test on their own.

const DASHBOARD_URL = process.env.DASHBOARD_URL || 'https://postiehooks.dev/app';

// App names and URLs are customer-controlled and go into HTML.
function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function buildFailedAlert({ appName, endpointUrl }) {
    return {
        subject: `Endpoint delivery failed for ${appName}`,
        html: `<p>Endpoint <strong>${escapeHtml(endpointUrl)}</strong> of application <strong>${escapeHtml(appName)}</strong> has failed all retry attempts and will not be retried again.</p>
<p>See the failed deliveries in your <a href="${escapeHtml(DASHBOARD_URL)}">dashboard</a>.</p>`,
    };
}

function buildPausedAlert({ appName, endpointUrl }) {
    return {
        subject: `Postie paused an endpoint for ${appName}`,
        html: `<p>Endpoint <strong>${escapeHtml(endpointUrl)}</strong> of application <strong>${escapeHtml(appName)}</strong> failed 5 times within a minute, so Postie paused it for 5 minutes. After that it sends one test delivery, and carries on if that succeeds. Deliveries wait during the pause and don't use up their attempts.</p>
<p>If you changed or moved the receiver, update the endpoint in your <a href="${escapeHtml(DASHBOARD_URL)}">dashboard</a>.</p>`,
    };
}

module.exports = { escapeHtml, buildFailedAlert, buildPausedAlert };
