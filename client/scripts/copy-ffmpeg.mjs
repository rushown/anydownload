// Copies the ffmpeg.wasm core into public/ so the app serves it itself (no CDN needed).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(root, 'node_modules/@ffmpeg/core/dist/esm');
const dst = path.join(root, 'public/ffmpeg');
if (!fs.existsSync(src)) { console.warn('[copy-ffmpeg] @ffmpeg/core not installed yet, skipping'); process.exit(0); }
fs.mkdirSync(dst, { recursive: true });
for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) fs.copyFileSync(path.join(src, f), path.join(dst, f));
console.log('[copy-ffmpeg] copied ffmpeg core to public/ffmpeg');
