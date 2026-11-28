// Streams media bytes from the source site to the browser.
// Sites like YouTube throttle long single requests, so we fetch in 8 MB ranges
// and pipe them back-to-back. Nothing is stored on disk.
import net from 'node:net';
import { fetch } from 'undici';
import { config } from './config.js';
import { dispatcher, isBlockedHost, isPrivateIp } from './net.js';
import { open } from './token.js';

const CHUNK = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function parseRange(h) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(h || ''); // suffix ranges (bytes=-N) are served as a full response
  if (!m) return null;
  const r = { start: Number(m[1]), end: m[2] === '' ? null : Number(m[2]) };
  return r.end != null && r.end < r.start ? null : r;
}

function checkUrl(u) {
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('bad protocol'), { status: 400 });
  if (config.allowPrivate) return;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHost(host) || (net.isIP(host) && isPrivateIp(host))) throw Object.assign(new Error('blocked host'), { status: 403 });
}

async function upstream(p, range, signal) {
  const headers = { ...p.h };
  if (range) headers.Range = range;
  let url = new URL(p.u);
  for (let hop = 0; ; hop++) {
    checkUrl(url);
    const r = await fetch(url, { headers, signal, redirect: 'manual', dispatcher });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      await r.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw Object.assign(new Error('too many redirects'), { status: 502 });
      url = new URL(r.headers.get('location'), url);
      continue;
    }
    if (!r.ok) {
      await r.body?.cancel().catch(() => {});
      throw Object.assign(new Error(`upstream ${r.status}`), { status: r.status });
    }
    return r;
  }
}

// Copy a web stream to the response, honouring backpressure. Resolves early if the client goes away.
async function pump(body, res) {
  if (!body) return;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (res.destroyed) return;
      if (!res.write(value)) {
        await new Promise((ok) => {
          const fin = () => { res.off('drain', fin); res.off('close', fin); ok(); };
          res.on('drain', fin); res.on('close', fin);
        });
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

export async function relay(req, res, { download = null, cache = false } = {}) {
  const p = open(req.params.token);
  if (!p) return res.status(410).json({ error: 'Link expired. Paste the video link again.' });

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  try {
    const want = parseRange(req.headers.range);
    const start = want?.start ?? 0;

    // First chunk tells us the total size (Content-Range) and whether ranges work.
    const firstEnd = want?.end != null ? Math.min(want.end, start + CHUNK - 1) : start + CHUNK - 1;
    let first;
    try {
      first = await upstream(p, `bytes=${start}-${firstEnd}`, ac.signal);
    } catch (e) {
      if (e.status === 416) return res.status(416).set('Content-Range', 'bytes */*').end();
      throw e;
    }
    const type = first.headers.get('content-type') || 'application/octet-stream';
    const common = {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cache ? 'public, max-age=3600' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (download) common['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(download)}`;

    if (first.status !== 206) {
      // Source ignores ranges: pass the whole thing through.
      const len = first.headers.get('content-length');
      res.writeHead(200, { ...common, ...(len ? { 'Content-Length': len } : {}) });
      await pump(first.body, res);
      return res.end();
    }

    const total = Number((first.headers.get('content-range') || '').split('/')[1]) || null;
    const end = want?.end != null ? (total ? Math.min(want.end, total - 1) : want.end) : total != null ? total - 1 : null;
    if (end == null) {
      // Unknown size: stream the first chunk then keep asking until the source says we're done.
      res.writeHead(200, common);
    } else if (want) {
      res.writeHead(206, { ...common, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${total ?? '*'}` });
    } else {
      res.writeHead(200, { ...common, 'Content-Length': end + 1 });
    }

    await pump(first.body, res);
    let pos = firstEnd + 1;
    while (!res.destroyed && (end == null || pos <= end)) {
      const to = end == null ? pos + CHUNK - 1 : Math.min(end, pos + CHUNK - 1);
      let r;
      try { r = await upstream(p, `bytes=${pos}-${to}`, ac.signal); } catch (e) { if (e.status === 416) break; throw e; }
      const got = Number(r.headers.get('content-length') || 0);
      await pump(r.body, res);
      if (end == null && got < CHUNK) break;
      pos = to + 1;
    }
    res.end();
  } catch (e) {
    if (ac.signal.aborted) return;
    console.error('[relay]', e.message, e.cause ? `(${e.cause.code || ''} ${e.cause.message || ''})` : '');
    if (!res.headersSent) {
      const msg = e.status === 403 ? 'The site refused the download. Try again.' : 'Download failed. Try again.';
      res.status(502).json({ error: msg });
    } else res.destroy();
  }
}
