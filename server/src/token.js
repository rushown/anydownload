// Encrypted, stateless tokens: the relay only ever fetches URLs this server resolved itself.
// AES-256-GCM both authenticates the token and hides its contents (source URLs and any
// Cookie headers from the server's cookies.txt must never be readable by visitors).
import crypto from 'node:crypto';
import { config } from './config.js';

const key = crypto.createHash('sha256').update('anydownload:token:' + config.secret).digest();

export function seal(payload) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + config.tokenTtl });
  const enc = Buffer.concat([c.update(body, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64url');
}

export function open(token) {
  try {
    const buf = Buffer.from(String(token || ''), 'base64url');
    if (buf.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const p = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
    return p.exp > Date.now() / 1000 ? p : null;
  } catch {
    return null;
  }
}
