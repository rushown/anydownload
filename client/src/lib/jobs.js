import { fetchBytes, streamUrl } from './api.js';
import { convert, enqueue, loadEngine, engineReady } from './engine.js';

export const AUDIO_FORMATS = [
  { key: 'mp3-320', fmt: 'mp3', br: 320, label: 'MP3', detail: '320 kbps · best' },
  { key: 'mp3-192', fmt: 'mp3', br: 192, label: 'MP3', detail: '192 kbps' },
  { key: 'mp3-128', fmt: 'mp3', br: 128, label: 'MP3', detail: '128 kbps · small' },
  { key: 'm4a', fmt: 'm4a', label: 'M4A', detail: 'AAC' },
  { key: 'opus', fmt: 'opus', br: 160, label: 'OPUS', detail: '160 kbps · tiny' },
  { key: 'flac', fmt: 'flac', label: 'FLAC', detail: 'lossless' },
  { key: 'wav', fmt: 'wav', label: 'WAV', detail: 'uncompressed' },
];

// Keep in-browser processing within what tabs can safely hold in memory.
const memLimit = () => ((navigator.deviceMemory || 8) <= 4 ? 700e6 : 1.6e9);

export function estimateAudio(a, info, seconds) {
  const d = seconds || info.duration || 0;
  if (!d) return 0;
  switch (a.fmt) {
    case 'mp3': case 'opus': return (a.br * 1000 / 8) * d;
    case 'm4a': return info.audio?.aac && info.audio.size ? info.audio.size * (d / info.duration) : (192000 / 8) * d;
    case 'wav': return 44100 * 2 * 2 * d;
    case 'flac': return 44100 * 2 * 2 * d * 0.55;
    default: return 0;
  }
}

const tsLabel = (x) => {
  x = Math.round(x);
  const h = (x / 3600) | 0, m = ((x % 3600) / 60) | 0, s = x % 60;
  return h ? `${h}h${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s` : `${m}m${String(s).padStart(2, '0')}s`;
};

export function fileName(info, ext, cut, extra = '') {
  const base = (info.title || 'video').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'video';
  const c = cut ? ` (${tsLabel(cut.a)}-${tsLabel(cut.b)})` : '';
  return `${base}${extra ? ' ' + extra : ''}${c}.${ext}`;
}

function save(data, name, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  return url; // kept so the user can save again
}

function directSave(token, name) {
  const a = document.createElement('a');
  a.href = streamUrl(token, name); a.download = name; document.body.append(a); a.click(); a.remove();
}

/**
 * Run one download. update({stage, p, speed, msg}) is called as it goes.
 * stage: queued | download | engine | process | done | error
 */
export async function runJob({ info, choice, cut, exact, update }) {
  const clip = cut ? { a: cut.a, b: cut.b } : null;
  const seek = clip ? ['-ss', clip.a.toFixed(3), '-t', (clip.b - clip.a).toFixed(3)] : [];

  if (choice.type === 'video') {
    const o = choice.opt;
    const name = fileName(info, 'mp4', clip, o.label !== 'Original' ? o.label : '');
    // Already a single MP4 and no cut: let the browser save it straight to disk (no memory, no engine).
    if (!o.audio && !clip && o.video.ext === 'mp4') {
      directSave(o.video.token, name);
      return update({ stage: 'done', msg: 'saving via your browser' });
    }
    if (o.size > memLimit()) throw new Error('Too big to process in the browser — pick a lower resolution.');

    const vb = o.video.size || 1, ab = o.audio?.size || 0, tot = vb + ab;
    let gotV = 0, gotA = 0, spV = 0, spA = 0;
    const tick = () => update({ stage: 'download', p: (gotV + gotA) / tot, speed: spV + spA });
    const engine = loadEngine();
    const [v, a] = await Promise.all([
      fetchBytes(o.video.token, { onProgress: (g, t, s) => { gotV = g; spV = s; tick(); } }),
      o.audio ? fetchBytes(o.audio.token, { onProgress: (g, t, s) => { gotA = g; spA = s; tick(); } }) : null,
    ]);
    if (!engineReady()) update({ stage: 'engine', p: 0 });
    await engine;

    return enqueue(async () => {
      const exactCut = clip && exact;
      update({ stage: 'process', p: 0, msg: exactCut ? 'encoding' : o.audio ? 'merging' : 'cutting' });
      const inputs = [{ name: 'v.' + o.video.ext, data: v }];
      const args = [...seek, '-i', inputs[0].name];
      if (a) { inputs.push({ name: 'a.' + o.audio.ext, data: a }); args.push(...seek, '-i', inputs[1].name); }
      args.push('-map', '0:v:0', '-map', a ? '1:a:0' : '0:a:0?');
      if (exactCut) args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k');
      else args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
      args.push('-movflags', '+faststart');
      const out = await convert({ inputs, args, output: 'out.mp4', onProgress: (p) => update({ stage: 'process', p }) });
      const url = save(out, name, 'video/mp4');
      update({ stage: 'done', url, name, msg: '' });
    });
  }

  // ----- audio -----
  const f = choice.fmt;
  const src = info.audio;
  if (!src) throw new Error('No audio found in this video.');
  const name = fileName(info, f.fmt, clip);
  if (f.fmt === 'm4a' && src.aac && src.ext === 'm4a' && src.kind === 'a' && !clip) {
    directSave(src.token, name);
    return update({ stage: 'done', msg: 'saving via your browser' });
  }
  if (src.size > memLimit()) throw new Error('Too long to process in the browser.');
  const engine = loadEngine();
  const data = await fetchBytes(src.token, { onProgress: (g, t, s) => update({ stage: 'download', p: t ? g / t : 0, speed: s }) });
  if (!engineReady()) update({ stage: 'engine', p: 0 });
  await engine;

  return enqueue(async () => {
    update({ stage: 'process', p: 0, msg: 'encoding' });
    const codec = {
      mp3: ['-c:a', 'libmp3lame', '-b:a', `${f.br}k`],
      m4a: src.aac ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'],
      opus: ['-c:a', 'libopus', '-b:a', `${f.br}k`],
      flac: ['-c:a', 'flac'],
      wav: ['-c:a', 'pcm_s16le'],
    }[f.fmt];
    const inName = 'in.' + (src.ext || 'bin');
    const args = [...seek, '-i', inName, '-vn', '-map', '0:a:0', ...codec];
    if (f.fmt === 'mp3') args.push('-id3v2_version', '3', '-metadata', `title=${info.title}`, '-metadata', `artist=${info.uploader || ''}`);
    if (f.fmt === 'm4a') args.push('-movflags', '+faststart');
    const out = await convert({ inputs: [{ name: inName, data }], args, output: 'out.' + f.fmt, onProgress: (p) => update({ stage: 'process', p }) });
    const mime = { mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav' }[f.fmt];
    const url = save(out, name, mime);
    update({ stage: 'done', url, name, msg: '' });
  });
}
