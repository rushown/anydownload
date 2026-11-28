import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { isBlockedHost, isPrivateIp } from './net.js';
import { seal } from './token.js';

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- input checks ----------
export async function cleanUrl(input) {
  const text = String(input || '').slice(0, 4000);
  const m = text.match(/https?:\/\/[^\s"'<>]+/i);
  let raw = m ? m[0] : text.trim();
  if (!m && /^[\w.-]+\.[a-z]{2,}\//i.test(raw)) raw = 'https://' + raw;
  let u;
  try { u = new URL(raw); } catch { throw new UserError("That doesn't look like a link."); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new UserError("That doesn't look like a link.");
  if (!config.allowPrivate) {
    // Block links to the server's own network (SSRF protection).
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (isBlockedHost(host)) throw new UserError('That link is not allowed.');
    const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!ips.length) throw new UserError('That website could not be found. Check the link.');
    if (ips.some(isPrivateIp)) throw new UserError('That link is not allowed.');
  }
  return u.toString();
}

export function friendly(msg = '') {
  const m = msg.toLowerCase();
  if (m.includes('unsupported url')) return 'This site isn’t supported.';
  if (m.includes('sign in to confirm') || m.includes('not a bot')) return 'The site is blocking this server. Add cookies (see README → Cookies).';
  if (m.includes('unable to connect') || m.includes('timed out') || m.includes('proxy')) return 'Network error reaching that site. Try again.';
  if (m.includes('is live') || m.includes('live event') || m.includes('premieres in')) return 'Live streams can’t be downloaded.';
  if (m.includes('private') || m.includes('login') || m.includes('log in') || m.includes('age-restricted') || m.includes('age restricted') || m.includes('cookies'))
    return 'This post needs a login (private or age‑restricted).';
  if (m.includes('not available') || m.includes('removed') || m.includes('404') || m.includes('does not exist')) return 'This video is unavailable or was removed.';
  return 'Couldn’t read that link. Check it and try again.';
}

// ---------- run yt-dlp ----------
// yt-dlp is heavy (~100 MB RAM each): cap how many run at once and how many may wait.
let running = 0;
const waiting = [];
async function slot() {
  if (running < config.maxProbes) { running++; return; }
  if (waiting.length >= config.maxProbes * 10) throw new UserError('The server is busy. Try again in a minute.', 503);
  await new Promise((ok) => waiting.push(ok));
  running++;
}
function release() {
  running--;
  waiting.shift()?.();
}

// yt-dlp writes cookies back on exit: give every run its own copy so parallel runs can't corrupt the file.
function cookieCopy() {
  if (!config.cookies) return null;
  const p = path.join(os.tmpdir(), `anydownload-ck-${crypto.randomBytes(8).toString('hex')}.txt`);
  try { fs.copyFileSync(config.cookies, p); fs.chmodSync(p, 0o600); return p; } catch { return null; }
}

async function runYtdlp(url) {
  await slot();
  const ck = cookieCopy();
  const args = ['-J', '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '20', ...config.ytdlpArgs];
  if (ck) args.push('--cookies', ck);
  args.push('--', url);
  try {
    return await new Promise((resolve, reject) => {
      const p = spawn(config.ytdlp, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const out = [];
      let outLen = 0, err = '';
      const timer = setTimeout(() => p.kill('SIGKILL'), config.probeTimeout * 1000);
      p.stdout.on('data', (d) => {
        outLen += d.length;
        if (outLen > 64 * 1024 * 1024) p.kill('SIGKILL'); // runaway output
        else out.push(d);
      });
      p.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
      p.on('error', (e) => { clearTimeout(timer); reject(new UserError(`yt-dlp not found (${e.code}). See README.`, 500)); });
      p.on('close', (code, sig) => {
        clearTimeout(timer);
        if (code === 0 && outLen) {
          try { return resolve(JSON.parse(Buffer.concat(out).toString('utf8'))); } catch { /* fallthrough */ }
        }
        if (sig === 'SIGKILL') return reject(new UserError('That link took too long to read. Try again.', 504));
        console.error('[yt-dlp]', err.trim().split('\n').slice(-3).join(' | '));
        reject(new UserError(friendly(err)));
      });
    });
  } finally {
    if (ck) fs.rm(ck, { force: true }, () => {});
    release();
  }
}

// Short cache: the same link pasted twice (or by many people) runs yt-dlp once.
const cache = new Map();
const CACHE_MS = 10 * 60_000;
function cached(key, fn) {
  const now = Date.now();
  for (const [k, v] of cache) if (v.t < now - CACHE_MS) cache.delete(k); else break;
  const hit = cache.get(key);
  if (hit) return hit.p;
  const p = fn();
  cache.set(key, { t: now, p });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  p.catch(() => cache.delete(key));
  return p;
}

// ---------- format picking ----------
const none = (c) => c === 'none';
const isDirect = (f) => f.url && /^https?$/.test(f.protocol || 'https') && !/\.m3u8|manifest|\.mpd/i.test(f.protocol || '');
const size = (f) => f.filesize || f.filesize_approx || 0;
const isAac = (f) => /mp4a|aac/i.test(f.acodec || '') || f.ext === 'm4a';
const isAvc = (f) => /avc|h264/i.test(f.vcodec || '');

function cookieHeader(f) {
  if (!f.cookies) return undefined;
  // yt-dlp gives "a=b; Domain=..; Path=/; c=d; ..." — keep only name=value pairs
  const skip = /^(domain|path|expires|max-age|secure|httponly|samesite)$/i;
  return f.cookies.split(/;\s*/).filter((p) => p.includes('=') && !skip.test(p.split('=')[0])).join('; ') || undefined;
}

function stream(f, kind) {
  const headers = { ...(f.http_headers || {}) };
  const c = cookieHeader(f);
  if (c) headers.Cookie = c;
  return {
    token: seal({ u: f.url, h: headers }),
    ext: f.ext, kind, size: size(f),
    vcodec: none(f.vcodec) ? null : f.vcodec || null,
    acodec: none(f.acodec) ? null : f.acodec || null,
  };
}

export async function probe(rawUrl) {
  const url = await cleanUrl(rawUrl);
  return cached(url, () => build(url));
}

async function build(url) {
  let i = await runYtdlp(url);
  if (i._type === 'playlist') {
    i = (i.entries || []).find(Boolean);
    if (!i) throw new UserError('No video found at that link.');
  }
  if (i.is_live) throw new UserError('Live streams can’t be downloaded.');
  const duration = i.duration || 0;
  if (duration > config.maxDuration) throw new UserError(`Videos longer than ${Math.round(config.maxDuration / 60)} minutes aren’t allowed here.`);

  const fmts = (i.formats?.length ? i.formats : [i]).filter(isDirect);
  if (!fmts.length) throw new UserError('This site only offers streaming formats that can’t be downloaded in the browser yet.');

  const hasV = (f) => !none(f.vcodec) && (f.vcodec || f.height || ['mp4', 'webm', 'mov'].includes(f.ext));
  const hasA = (f) => !none(f.acodec);
  const audioOnly = fmts.filter((f) => none(f.vcodec) && hasA(f) && f.acodec);
  const videoOnly = fmts.filter((f) => hasV(f) && none(f.acodec));
  const combined = fmts.filter((f) => hasV(f) && !none(f.acodec));

  // best audio: prefer AAC (copies straight into MP4), then highest bitrate
  const rankA = (f) => (isAac(f) ? 1e6 : 0) + (f.abr || f.tbr || 0);
  const bestAudio = [...audioOnly].sort((a, b) => rankA(b) - rankA(a))[0] || null;
  const bestAnyAudio = [...audioOnly].sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0] || null;

  // video options per height: prefer a single combined MP4 (no merge needed), else H.264 video-only + audio
  const rankV = (f) => (f.ext === 'mp4' ? 2e6 : 0) + (isAvc(f) ? 1e6 : 0) + (f.tbr || 0);
  const byH = new Map();
  for (const f of [...combined, ...videoOnly]) {
    const h = f.height || 0;
    const cur = byH.get(h);
    const single = !none(f.acodec);
    const score = rankV(f) + (single && f.ext === 'mp4' ? 5e6 : 0);
    if (!cur || score > cur.score) byH.set(h, { f, single, score });
  }
  const video = [...byH.entries()]
    .filter(([, o]) => o.single || bestAudio)
    .sort((a, b) => b[0] - a[0])
    .map(([h, { f, single }]) => {
      const w = f.width;
      const short = h ? (w ? Math.min(w, h) : h) : 0;
      return {
        key: `v${h}`,
        label: short ? `${short}p` : 'Original',
        res: w && h ? `${w}×${h}` : h ? `${h}p` : 'source',
        fps: f.fps ? Math.round(f.fps) : null,
        size: size(f) + (single ? 0 : size(bestAudio)),
        video: stream(f, single ? 'av' : 'v'),
        audio: single ? null : stream(bestAudio, 'a'),
      };
    })
    // keep one row per label (the best)
    .filter((o, idx, arr) => arr.findIndex((x) => x.label === o.label) === idx);

  // audio source for audio outputs: smallest combined if there is no audio-only stream
  const aSrc = bestAnyAudio || [...combined].sort((a, b) => size(a) - size(b))[0] || null;

  return {
    id: i.id,
    title: i.title || 'Untitled',
    uploader: i.uploader || i.channel || i.uploader_id || '',
    duration,
    platform: i.extractor_key || '',
    thumb: i.thumbnail ? seal({ u: i.thumbnail, h: { 'User-Agent': i.http_headers?.['User-Agent'] || 'Mozilla/5.0' } }) : null,
    url: i.webpage_url || url,
    video,
    audio: aSrc ? { ...stream(aSrc, aSrc === bestAnyAudio ? 'a' : 'av'), abr: aSrc.abr || null, aac: isAac(aSrc) } : null,
  };
}
