const { EventEmitter } = require('events');
const { onShutdown } = require('../src/utils/shutdown');

// docs/GRACEFUL_SHUTDOWN.md: on SIGTERM each process finishes what it has in
// hand (capped), then exits. No DB or broker needed.
describe('onShutdown', () => {
    let consoleSpies;

    beforeEach(() => {
        consoleSpies = ['log', 'error'].map((name) => jest.spyOn(console, name).mockImplementation(() => {}));
    });

    afterEach(() => {
        consoleSpies.forEach((spy) => spy.mockRestore());
    });

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function setup(cleanup, timeoutMs = 1000) {
        const proc = new EventEmitter();
        const exit = jest.fn();
        const run = onShutdown('test', cleanup, { timeoutMs, exit, proc });
        return { proc, exit, run };
    }

    test('SIGTERM runs cleanup, then exits 0', async () => {
        const cleanup = jest.fn().mockResolvedValue();
        const { proc, exit } = setup(cleanup);

        proc.emit('SIGTERM');
        await sleep(10);

        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(exit).toHaveBeenCalledWith(0);
    });

    test('does not exit until cleanup has finished', async () => {
        let finish;
        const cleanup = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
        const { proc, exit } = setup(cleanup);

        proc.emit('SIGTERM');
        await sleep(20);
        expect(exit).not.toHaveBeenCalled();

        finish();
        await sleep(10);
        expect(exit).toHaveBeenCalledWith(0);
    });

    test('a second signal while stopping is ignored', async () => {
        const cleanup = jest.fn().mockResolvedValue();
        const { proc, exit } = setup(cleanup);

        proc.emit('SIGTERM');
        proc.emit('SIGINT');
        await sleep(10);

        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(exit).toHaveBeenCalledTimes(1);
    });

    test('cleanup that throws still exits, with code 1', async () => {
        const cleanup = jest.fn().mockRejectedValue(new Error('Channel closed'));
        const { proc, exit } = setup(cleanup);

        proc.emit('SIGTERM');
        await sleep(10);

        expect(exit).toHaveBeenCalledWith(1);
    });

    test('cleanup that runs past the cap still exits, with code 1', async () => {
        const cleanup = jest.fn(() => new Promise(() => {}));
        const { proc, exit } = setup(cleanup, 30);

        proc.emit('SIGTERM');
        await sleep(60);

        expect(exit).toHaveBeenCalledWith(1);
    });
});
