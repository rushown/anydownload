import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { probe, UserError } from './ytdlp.js';
import { relay } from './relay.js';

const app = express();
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');

// Basic hardening headers (the YouTube preview player needs a referrer, so keep it origin-only).
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

const allowAll = config.origins.includes('*');
app.use('/api', cors({
  origin: allowAll ? true : config.origins,
  exposedHeaders: ['Content-Length', 'Content-Range', 'Content-Disposition'],
  maxAge: 600,
}));
app.use('/api', express.json({ limit: '8kb' }));

const limit = (max) => rateLimit({ windowMs: 60_000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many requests. Wait a minute and try again.' } });

let ytdlpVersion = null;
execFile(config.ytdlp, ['--version'], { timeout: 15_000 }, (err, out) => {
  ytdlpVersion = err ? null : out.trim();
  if (err) console.error(`[anydownload] yt-dlp not runnable at "${config.ytdlp}": ${err.code || err.message}`);
  else console.log(`[anydownload] yt-dlp ${ytdlpVersion}`);
});

app.get('/api/health', (_req, res) => res.json({ ok: true, ytdlp: ytdlpVersion }));

app.post('/api/info', limit(config.infoPerMinute), async (req, res) => {
  try {
    res.json(await probe(req.body?.url));
  } catch (e) {
    const status = e instanceof UserError ? e.status : 500;
    if (status === 500) console.error('[info]', e);
    res.status(status).json({ error: e instanceof UserError ? e.message : 'Something went wrong.' });
  }
});

app.get('/api/stream/:token', limit(config.streamsPerMinute), (req, res) => {
  const name = typeof req.query.dl === 'string' ? req.query.dl.replace(/[\u0000-\u001f"\\/]/g, '').slice(0, 180) : null;
  relay(req, res, { download: name || null });
});

app.get('/api/thumb/:token', limit(120), (req, res) => relay(req, res, { cache: true }));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Optional: serve the built React app from the same server (one-service deploy).
const staticDir = config.staticDir && path.resolve(config.staticDir);
if (staticDir && fs.existsSync(path.join(staticDir, 'index.html'))) {
  app.use(compression()); // static files only — media streams are never compressed
  app.use(express.static(staticDir, {
    index: false,
    setHeaders: (res, file) => {
      if (/[\\/]assets[\\/]|[\\/]ffmpeg[\\/]/.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(staticDir, 'index.html'));
  });
  console.log(`[anydownload] serving web app from ${staticDir}`);
} else if (staticDir) {
  console.warn(`[anydownload] STATIC_DIR=${staticDir} has no index.html — web app not served`);
}

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

// Malformed JSON and other unexpected errors: answer with JSON, never a stack trace.
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('[error]', err);
  if (res.headersSent) return res.destroy();
  res.status(status).json({ error: status < 500 ? 'Bad request.' : 'Something went wrong.' });
});

const server = app.listen(config.port, config.host, () => console.log(`[anydownload] listening on ${config.host}:${config.port}`));
server.keepAliveTimeout = 65_000; // longer than common load-balancer idle timeouts
server.headersTimeout = 66_000;
server.requestTimeout = 0; // long downloads are fine; stalled upstreams are cut by the relay's own timeouts

// Graceful shutdown (hosts send SIGTERM on redeploy; node as PID 1 ignores it otherwise).
let closing = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    console.log(`[anydownload] ${sig}: shutting down`);
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
