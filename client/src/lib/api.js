const BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

export const apiUrl = (path) => BASE + path;
export const streamUrl = (token, download) =>
  apiUrl(`/api/stream/${token}${download ? `?dl=${encodeURIComponent(download)}` : ''}`);
export const thumbUrl = (token) => (token ? apiUrl(`/api/thumb/${token}`) : null);

export async function getInfo(url) {
  let r;
  try {
    r = await fetch(apiUrl('/api/info'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
  } catch {
    throw new Error('Server unreachable. It may be waking up — try again in a few seconds.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}

/** Download a relayed stream into memory with progress. */
export async function fetchBytes(token, { onProgress, signal } = {}) {
  const r = await fetch(streamUrl(token), { signal });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `Download failed (${r.status}).`);
  }
  const total = Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader();
  let buf = total ? new Uint8Array(total) : null;
  const parts = [];
  let got = 0, last = performance.now(), lastGot = 0, speed = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (buf && got + value.length <= total) buf.set(value, got);
    else parts.push(value);
    got += value.length;
    const now = performance.now();
    if (now - last > 400) {
      speed = speed ? speed * 0.6 + ((got - lastGot) / ((now - last) / 1000)) * 0.4 : (got - lastGot) / ((now - last) / 1000);
      last = now; lastGot = got;
    }
    onProgress?.(got, total, speed);
  }
  if (!buf || parts.length) {
    // Unknown length (or source sent more than announced): join everything.
    const all = new Uint8Array(got);
    let o = 0;
    if (buf) { all.set(buf.subarray(0, Math.min(total, got)), 0); o = Math.min(total, got); }
    for (const p of parts) { all.set(p, o); o += p.length; }
    return all;
  }
  return got === total ? buf : buf.subarray(0, got);
}
