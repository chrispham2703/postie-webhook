// retryPoller has no Resend key on Railway but loads email.js through
// monitorService. Loading it must not throw, or the service crashes on start.
describe('email.js without RESEND_API_KEY', () => {
    const saved = process.env.RESEND_API_KEY;

    // Empty, not deleted: dotenv and Prisma both refill a missing variable from
    // a local .env, but never overwrite one that is set. Railway has no .env.
    beforeEach(() => { process.env.RESEND_API_KEY = ''; });
    afterEach(() => {
        if (saved === undefined) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = saved;
    });

    test('loads without throwing', () => {
        jest.isolateModules(() => {
            expect(() => require('../src/utils/email')).not.toThrow();
        });
    });

    test('loading the retry poller and recovery scan does not throw either', () => {
        jest.isolateModules(() => {
            expect(() => require('../src/workers/retryPoller')).not.toThrow();
            expect(() => require('../src/workers/recoveryScan')).not.toThrow();
        });
    });

    test('a send fails as a rejected promise the callers already catch, not a crash', async () => {
        let email;
        jest.isolateModules(() => { email = require('../src/utils/email'); });

        await expect(email.sendOpsAlert('owner@example.com', { subject: 's', html: 'h' })).rejects.toThrow('Missing API key');
    });
});
