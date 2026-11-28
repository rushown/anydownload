// Network safety: refuse to connect to the server's own network (SSRF protection).
// The check runs inside the socket's DNS lookup, so it also covers redirects and
// DNS-rebinding tricks, not just the link the user pasted.
import dns from 'node:dns';
import net from 'node:net';
import { Agent } from 'undici';
import { config } from './config.js';

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96]])
  blocked.addSubnet(a, p, 'ipv6');

export function isPrivateIp(ip) {
  const fam = net.isIP(ip);
  if (!fam) return true;
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); // IPv4-mapped IPv6
  if (m) return blocked.check(m[1], 'ipv4');
  return blocked.check(ip, fam === 4 ? 'ipv4' : 'ipv6');
}

export function isBlockedHost(host) {
  host = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal');
}

function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    // IPv4 first: many hosts (and free PaaS boxes) have broken IPv6 routes.
    const ok = (config.allowPrivate ? addrs : addrs.filter((a) => !isPrivateIp(a.address))).sort((a, b) => a.family - b.family);
    if (!ok.length) return cb(Object.assign(new Error(`blocked address for ${hostname}`), { code: 'EBLOCKED' }));
    if (options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

// Shared connection pool for all upstream media requests.
export const dispatcher = new Agent({
  // Node's default 250 ms per-address attempt is too short on slow links and fails with ETIMEDOUT.
  connect: { lookup: safeLookup, timeout: 15_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 2_500 },
  headersTimeout: 30_000,
  bodyTimeout: 60_000, // a stalled source fails instead of hanging the request forever
  keepAliveTimeout: 10_000,
});
