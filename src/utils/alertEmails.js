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

// The emails below go to whoever runs Postie, not to customers. Counts and
// worker names only, never a customer's URL or data.
const OPS_SUBJECTS = {
    alert: 'Postie: deliveries are not going out',
    update: 'Postie: the problem changed',
    reminder: 'Postie: still broken',
};

function describeProblem({ silent, stuck, oldestStuckMin }) {
    const lines = silent.map(({ name, minutes }) => (minutes === null
        ? `${name}: no heartbeat yet`
        : `${name}: no heartbeat for ${minutes} min`));
    if (stuck > 0) {
        const noun = stuck === 1 ? 'delivery' : 'deliveries';
        lines.push(`${stuck} ${noun} stuck, oldest ${oldestStuckMin} min`);
    }
    return lines;
}

// action: 'alert' | 'update' | 'reminder'
function buildOpsProblemAlert(action, problem, sinceMin) {
    const lines = describeProblem(problem).map((line) => `<li>${escapeHtml(line)}</li>`).join('');
    const since = action === 'alert' ? '' : `<p>The problem started ${sinceMin} min ago.</p>`;
    return {
        subject: OPS_SUBJECTS[action],
        html: `<ul>${lines}</ul>${since}`,
    };
}

function buildOpsAllClear(minutes) {
    return {
        subject: `Postie: all clear (problem lasted ${minutes} min)`,
        html: '<p>Workers are running and nothing is stuck.</p>',
    };
}

module.exports = {
    escapeHtml,
    buildFailedAlert,
    buildPausedAlert,
    describeProblem,
    buildOpsProblemAlert,
    buildOpsAllClear,
};
