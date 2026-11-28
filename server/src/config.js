import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const env = process.env;

function cookiesFile() {
  if (env.COOKIES_FILE && fs.existsSync(env.COOKIES_FILE)) return env.COOKIES_FILE;
  if (env.COOKIES_B64) {
    // Hosts like Render can't mount files easily: paste cookies.txt as base64 in an env var.
    const p = path.join(os.tmpdir(), 'anydownload-cookies.txt');
    fs.writeFileSync(p, Buffer.from(env.COOKIES_B64, 'base64'), { mode: 0o600 });
    return p;
  }
  return null;
}

const num = (v, d) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

let secret = env.SECRET;
if (secret && secret.length < 16) console.warn('[anydownload] SECRET is short — use at least 32 random characters.');
if (!secret) {
  secret = crypto.randomBytes(32).toString('hex');
  console.warn('[anydownload] SECRET not set — using a random one. Links break when the server restarts.');
}

export const config = {
  port: num(env.PORT, 8787),
  host: env.HOST || '0.0.0.0', // 127.0.0.1 = only this computer
  secret,
  // Comma-separated list of allowed browser origins, or * for any.
  origins: (env.CLIENT_ORIGIN || '*').split(',').map((s) => s.trim()).filter(Boolean),
  ytdlp: env.YTDLP_PATH || 'yt-dlp',
  // Extra yt-dlp args. Node is used as the JS runtime YouTube now requires.
  ytdlpArgs: (env.YTDLP_ARGS ?? '--js-runtimes node').split(' ').filter(Boolean),
  cookies: cookiesFile(),
  maxDuration: num(env.MAX_DURATION, 3 * 3600), // seconds
  infoPerMinute: num(env.INFO_PER_MINUTE, 20),
  streamsPerMinute: num(env.STREAMS_PER_MINUTE, 60),
  maxProbes: Math.max(1, num(env.MAX_PROBES, 3)), // yt-dlp processes at once
  probeTimeout: num(env.PROBE_TIMEOUT, 60), // seconds
  // How many reverse proxies sit in front (Render/Railway/Fly: 1). 0 when exposed directly,
  // otherwise visitors can fake X-Forwarded-For and dodge rate limits.
  trustProxy: num(env.TRUST_PROXY, 1),
  allowPrivate: env.ALLOW_PRIVATE === '1', // allow localhost / LAN links (development only)
  staticDir: env.STATIC_DIR || '',
  tokenTtl: 6 * 3600, // seconds; site media URLs usually expire around then
};
