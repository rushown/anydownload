// In-browser conversion with ffmpeg.wasm (single-threaded core, runs in a Web Worker).
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';

const BASE = import.meta.env.VITE_FFMPEG_BASE || new URL('ffmpeg/', document.baseURI).href;
const CORE_SIZE = 32_232_419;

let ff = null;
let loading = null;
let onProg = null;
let logTail = [];

export function engineReady() {
  return !!ff;
}

export function loadEngine(onProgress) {
  if (ff) return Promise.resolve(ff);
  if (!loading) {
    const listeners = new Set();
    loading = (async () => {
      const f = new FFmpeg();
      f.on('progress', ({ progress }) => onProg?.(Math.max(0, Math.min(1, progress))));
      f.on('log', ({ message }) => { logTail.push(message); if (logTail.length > 30) logTail.shift(); });
      const coreURL = await toBlobURL(BASE + 'ffmpeg-core.js', 'text/javascript');
      const wasmURL = await toBlobURL(BASE + 'ffmpeg-core.wasm', 'application/wasm', true, (e) =>
        listeners.forEach((cb) => cb(e.received / (e.total > 0 ? e.total : CORE_SIZE))));
      await f.load({ coreURL, wasmURL });
      ff = f;
      return f;
    })();
    loading.listeners = listeners;
    loading.catch(() => { loading = null; });
  }
  if (onProgress) loading.listeners?.add(onProgress);
  return loading;
}

// One conversion at a time keeps memory use low.
let chain = Promise.resolve();
export function enqueue(fn) {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p;
}

/**
 * Run ffmpeg on in-memory inputs.
 * inputs: [{ name, data: Uint8Array }]  args: ffmpeg args  output: file name
 */
export async function convert({ inputs, args, output, onProgress }) {
  const f = await loadEngine();
  logTail = [];
  onProg = onProgress;
  try {
    for (const i of inputs) await f.writeFile(i.name, i.data);
    const code = await f.exec([...args, output]);
    if (code !== 0) throw new Error('Conversion failed: ' + (logTail.filter((l) => /error|invalid|unknown/i.test(l)).slice(-1)[0] || `ffmpeg exited ${code}`));
    return await f.readFile(output);
  } catch (e) {
    // A crash (often out of memory) leaves the wasm instance unusable: drop it so the next job starts fresh.
    if (!/^Conversion failed/.test(e?.message || '')) {
      try { f.terminate(); } catch { /* ignore */ }
      ff = null; loading = null;
      if (/memory|allocation|OOM/i.test(String(e?.message || e))) throw new Error('Ran out of memory — pick a lower resolution or a shorter clip.');
    }
    throw e;
  } finally {
    onProg = null;
    if (ff === f) for (const n of [...inputs.map((i) => i.name), output]) await f.deleteFile(n).catch(() => {});
  }
}
