// Railway sends SIGTERM before it stops the old version on a deploy. We get a
// short window to finish the work in hand; after that it force-kills us.
// docs/GRACEFUL_SHUTDOWN.md
const DEFAULT_TIMEOUT_MS = 10 * 1000;

function onShutdown(name, cleanup, {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    exit = process.exit,
    proc = process,
} = {}) {
    let stopping = false;

    async function run(signal) {
        if (stopping) return;
        stopping = true;
        console.log(`[${name}] ${signal} received, shutting down`);

        let timer;
        const timedOut = new Promise((resolve) => {
            timer = setTimeout(() => resolve('timeout'), timeoutMs);
        });
        let code = 0;
        try {
            const result = await Promise.race([cleanup().then(() => 'done'), timedOut]);
            if (result === 'timeout') {
                console.error(`[${name}] cleanup took longer than ${timeoutMs}ms, exiting anyway`);
                code = 1;
            }
        } catch (err) {
            console.error(`[${name}] cleanup failed:`, err.message);
            code = 1;
        }
        clearTimeout(timer);
        exit(code);
    }

    proc.on('SIGTERM', () => run('SIGTERM'));
    proc.on('SIGINT', () => run('SIGINT'));
    return run;
}

module.exports = { onShutdown };
