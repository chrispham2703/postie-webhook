const {
    isBlockedAddress,
    checkEndpointUrl,
    checkIpLiteral,
    makeSafeLookup,
} = require('../src/utils/safeUrl');

const FLAG = 'ALLOW_PRIVATE_ENDPOINT_URLS';

afterEach(() => {
    delete process.env[FLAG];
});

describe('isBlockedAddress', () => {
    test.each([
        ['0.0.0.0/8', '0.1.2.3'],
        ['10.0.0.0/8', '10.20.30.40'],
        ['100.64.0.0/10', '100.64.0.1'],
        ['127.0.0.0/8', '127.0.0.1'],
        ['169.254.0.0/16', '169.254.169.254'],
        ['172.16.0.0/12', '172.16.0.1'],
        ['172.16.0.0/12 (top)', '172.31.255.255'],
        ['192.0.0.0/24', '192.0.0.8'],
        ['192.168.0.0/16', '192.168.1.1'],
        ['198.18.0.0/15', '198.19.0.1'],
        ['224.0.0.0/4', '224.0.0.1'],
        ['240.0.0.0/4', '255.255.255.255'],
        ['::/128', '::'],
        ['::1/128', '::1'],
        ['fc00::/7', 'fc00::1'],
        ['fc00::/7 (Railway fd12::/16)', 'fd12:3456::1'],
        ['fe80::/10', 'fe80::1'],
        ['ff00::/8', 'ff02::1'],
        ['64:ff9b::/96 (NAT64)', '64:ff9b::7f00:1'],
        ['64:ff9b:1::/48 (local-use NAT64)', '64:ff9b:1::a9fe:a9fe'],
        ['::/96 (old IPv4-compatible form)', '::7f00:1'],
        ['::ffff:0:0:0/96 (IPv4-translated)', '::ffff:0:7f00:1'],
        ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
        ['IPv4-mapped loopback, hex form', '::ffff:7f00:1'],
    ])('%s: %s is blocked', (_range, ip) => {
        expect(isBlockedAddress(ip)).toBe(true);
    });

    test.each([
        ['just below 172.16.0.0/12', '172.15.255.255'],
        ['just above 172.16.0.0/12', '172.32.0.0'],
        ['just below 100.64.0.0/10', '100.63.255.255'],
        ['public IPv4', '93.184.216.34'],
        ['public IPv6', '2606:4700::1111'],
        ['IPv4-mapped public', '::ffff:8.8.8.8'],
    ])('%s: %s is allowed', (_label, ip) => {
        expect(isBlockedAddress(ip)).toBe(false);
    });

    test('something that is not an IP is blocked', () => {
        expect(isBlockedAddress('not-an-ip')).toBe(true);
    });
});

describe('checkEndpointUrl', () => {
    const publicResolve = async () => [{ address: '93.184.216.34', family: 4 }];

    test('accepts a public https URL', async () => {
        await expect(checkEndpointUrl('https://example.com/hook', { resolve: publicResolve })).resolves.toBe(true);
    });

    test.each(['ftp://example.com', 'file:///etc/passwd', 'not a url'])('rejects %s as not http(s)', async (url) => {
        await expect(checkEndpointUrl(url, { resolve: publicResolve })).rejects.toThrow('url must be an http or https URL');
    });

    test.each([
        'http://169.254.169.254/latest/meta-data',
        'http://127.0.0.1:3000',
        'http://[::1]/',
        // The URL parser turns these into 127.0.0.1.
        'http://2130706433',
        'http://0x7f.1',
    ])('rejects %s without needing DNS', async (url) => {
        const resolve = jest.fn(publicResolve);
        await expect(checkEndpointUrl(url, { resolve })).rejects.toThrow('url must not point to a private or internal address');
        expect(resolve).not.toHaveBeenCalled();
    });

    test('rejects a public name that resolves to a private address', async () => {
        const resolve = async () => [{ address: '127.0.0.1', family: 4 }];
        await expect(checkEndpointUrl('http://127.0.0.1.nip.io', { resolve })).rejects.toThrow('url must not point to a private or internal address');
    });

    test('rejects when any of the resolved addresses is private', async () => {
        const resolve = async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '10.0.0.5', family: 4 },
        ];
        await expect(checkEndpointUrl('https://mixed.example', { resolve })).rejects.toThrow('url must not point to a private or internal address');
    });

    test('a resolver error means the host could not be resolved', async () => {
        const resolve = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); };
        await expect(checkEndpointUrl('https://nothing.invalid', { resolve })).rejects.toThrow('url host could not be resolved');
    });

    test('with the flag on, private addresses are allowed but the scheme is still checked', async () => {
        process.env[FLAG] = 'true';
        const resolve = jest.fn(publicResolve);
        await expect(checkEndpointUrl('http://127.0.0.1:4000/hook', { resolve })).resolves.toBe(true);
        await expect(checkEndpointUrl('http://localhost:4000/hook', { resolve })).resolves.toBe(true);
        await expect(checkEndpointUrl('ftp://127.0.0.1', { resolve })).rejects.toThrow('url must be an http or https URL');
    });
});

describe('checkIpLiteral', () => {
    // Node skips the agent's lookup when the host is already an IP, so the
    // worker has to check these itself.
    test.each(['http://127.0.0.1:4000/hook', 'http://[::1]:4000/', 'http://2130706433/', 'http://169.254.169.254/'])(
        'throws ERR_BLOCKED_ADDRESS for %s',
        (url) => {
            expect(() => checkIpLiteral(url)).toThrow(expect.objectContaining({ code: 'ERR_BLOCKED_ADDRESS' }));
        }
    );

    test.each(['https://example.com/hook', 'http://93.184.216.34/'])('lets %s through', (url) => {
        expect(() => checkIpLiteral(url)).not.toThrow();
    });

    test('with the flag on, lets a private IP through', () => {
        process.env[FLAG] = 'true';
        expect(() => checkIpLiteral('http://127.0.0.1:4000/')).not.toThrow();
    });
});

describe('safeLookup', () => {
    function fakeLookup(...answers) {
        const calls = [];
        const fn = (hostname, options, callback) => {
            calls.push({ hostname, options });
            const next = answers.length > 1 ? answers.shift() : answers[0];
            if (next instanceof Error) return callback(next);
            callback(null, next);
        };
        fn.calls = calls;
        return fn;
    }

    function lookupOnce(safeLookup, hostname, options = {}) {
        return new Promise((resolve) => {
            safeLookup(hostname, options, (err, address, family) => resolve({ err, address, family }));
        });
    }

    test('public: calls back with that address', async () => {
        const safeLookup = makeSafeLookup(fakeLookup([{ address: '93.184.216.34', family: 4 }]));
        const { err, address, family } = await lookupOnce(safeLookup, 'example.com');
        expect(err).toBeNull();
        expect(address).toBe('93.184.216.34');
        expect(family).toBe(4);
    });

    test('with all: true, calls back with the whole list', async () => {
        const list = [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1111', family: 6 }];
        const safeLookup = makeSafeLookup(fakeLookup(list));
        const { err, address } = await lookupOnce(safeLookup, 'example.com', { all: true });
        expect(err).toBeNull();
        expect(address).toEqual(list);
    });

    test('private: calls back with ERR_BLOCKED_ADDRESS', async () => {
        const safeLookup = makeSafeLookup(fakeLookup([{ address: '169.254.169.254', family: 4 }]));
        const { err } = await lookupOnce(safeLookup, 'evil.example');
        expect(err.code).toBe('ERR_BLOCKED_ADDRESS');
        expect(err.message).toBe('blocked: evil.example resolves to a private address');
    });

    test('rebinding: public on the first lookup, private on the second → the second is blocked', async () => {
        const safeLookup = makeSafeLookup(fakeLookup(
            [{ address: '93.184.216.34', family: 4 }],
            [{ address: '127.0.0.1', family: 4 }],
        ));
        const first = await lookupOnce(safeLookup, 'rebind.example');
        const second = await lookupOnce(safeLookup, 'rebind.example');
        expect(first.err).toBeNull();
        expect(second.err.code).toBe('ERR_BLOCKED_ADDRESS');
    });

    test('a DNS error is passed through unchanged, not turned into a block', async () => {
        const dnsErr = Object.assign(new Error('getaddrinfo ENOTFOUND nothing.invalid'), { code: 'ENOTFOUND' });
        const safeLookup = makeSafeLookup(fakeLookup(dnsErr));
        const { err } = await lookupOnce(safeLookup, 'nothing.invalid');
        expect(err).toBe(dnsErr);
    });

    test('with the flag on, a private address is allowed', async () => {
        process.env[FLAG] = 'true';
        const safeLookup = makeSafeLookup(fakeLookup([{ address: '127.0.0.1', family: 4 }]));
        const { err, address } = await lookupOnce(safeLookup, 'localhost');
        expect(err).toBeNull();
        expect(address).toBe('127.0.0.1');
    });
});
