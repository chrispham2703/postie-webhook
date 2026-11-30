const dns = require('dns');
const net = require('net');

// Endpoint URLs must not reach Postie's own network (docs/SSRF_ENDPOINT_URLS.md).
// Checked when an endpoint is saved, and again on the address the worker's
// socket actually connects to, so a DNS change after creation can't get past.

const BLOCKED = new net.BlockList();
for (const [prefix, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10], // carrier NAT
    ['127.0.0.0', 8],
    ['169.254.0.0', 16], // link-local, cloud metadata
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4], // reserved, includes 255.255.255.255
]) {
    BLOCKED.addSubnet(prefix, bits, 'ipv4');
}
for (const [prefix, bits] of [
    ['::', 128],
    ['::1', 128],
    ['fc00::', 7], // unique local, includes Railway's fd12::/16
    ['fe80::', 10],
    ['ff00::', 8],
    ['64:ff9b::', 96], // NAT64
    ['64:ff9b:1::', 48], // local-use NAT64
    ['::', 96], // old IPv4-compatible form, ::127.0.0.1
    ['::ffff:0:0:0', 96], // IPv4-translated
]) {
    BLOCKED.addSubnet(prefix, bits, 'ipv6');
}

const PRIVATE_MSG = 'url must not point to a private or internal address';

// Local receivers live on 127.0.0.1. Never set on Railway.
function privateAllowed() {
    return process.env.ALLOW_PRIVATE_ENDPOINT_URLS === 'true';
}

function warnIfPrivateAllowed(processName) {
    if (privateAllowed()) {
        console.warn(`[${processName}] ALLOW_PRIVATE_ENDPOINT_URLS is on: endpoint URLs may point at internal addresses`);
    }
}

// IPv4-mapped IPv6 (::ffff:127.0.0.1) is matched by the IPv4 rules.
function isBlockedAddress(ip) {
    const family = net.isIP(ip);
    if (family === 0) return true;
    return BLOCKED.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

function blockedError(host) {
    const err = new Error(`blocked: ${host} resolves to a private address`);
    err.code = 'ERR_BLOCKED_ADDRESS';
    return err;
}

// new URL() is the parser axios uses, and it already turns 2130706433 and
// 0x7f.1 into 127.0.0.1. Brackets come off IPv6 hosts.
function parseHttpUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return { url, host: url.hostname.replace(/^\[|\]$/g, '') };
}

async function defaultResolve(host) {
    return dns.promises.lookup(host, { all: true, verbatim: true });
}

// For express-validator's .custom(): throws with the 422 message.
async function checkEndpointUrl(value, { resolve = defaultResolve } = {}) {
    const parsed = parseHttpUrl(value);
    if (!parsed) throw new Error('url must be an http or https URL');
    if (privateAllowed()) return true;

    const { host } = parsed;
    if (net.isIP(host)) {
        if (isBlockedAddress(host)) throw new Error(PRIVATE_MSG);
        return true;
    }

    let addresses;
    try {
        addresses = await resolve(host);
    } catch {
        throw new Error('url host could not be resolved');
    }
    if (addresses.length === 0) throw new Error('url host could not be resolved');
    // Any, not all: "pick a public one" could be raced by the same DNS.
    if (addresses.some((a) => isBlockedAddress(a.address))) throw new Error(PRIVATE_MSG);
    return true;
}

// Node skips the agent's lookup when the host is already an IP, so the worker
// checks those here before sending.
function checkIpLiteral(value) {
    if (privateAllowed()) return;
    const parsed = parseHttpUrl(value);
    if (parsed && net.isIP(parsed.host) && isBlockedAddress(parsed.host)) {
        throw blockedError(parsed.host);
    }
}

// The `lookup` for the worker's http(s) agents. The address checked here is
// the one the socket connects to, so there's no second lookup to race.
function makeSafeLookup(lookup = dns.lookup) {
    return function safeLookup(hostname, options, callback) {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        } else if (typeof options === 'number') {
            options = { family: options };
        }

        lookup(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) return callback(err);
            if (addresses.length === 0) {
                return callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }));
            }
            if (!privateAllowed() && addresses.some((a) => isBlockedAddress(a.address))) {
                return callback(blockedError(hostname));
            }
            if (options.all) return callback(null, addresses);
            callback(null, addresses[0].address, addresses[0].family);
        });
    };
}

const safeLookup = makeSafeLookup();

module.exports = {
    isBlockedAddress,
    checkEndpointUrl,
    checkIpLiteral,
    makeSafeLookup,
    safeLookup,
    warnIfPrivateAllowed,
};
