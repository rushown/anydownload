import { useCallback, useEffect, useRef, useState } from 'react';
import { getInfo, thumbUrl } from './lib/api.js';
import { AUDIO_FORMATS, estimateAudio, runJob } from './lib/jobs.js';
import { badge, dur, mb } from './lib/format.js';
import Cutter from './components/Cutter.jsx';
import { ArrowIcon, CheckIcon, DownIcon, LogoMark, Spinner } from './components/Icons.jsx';

const SITES = ['youtube', 'tiktok', 'instagram', 'x', 'facebook', 'reddit', 'vimeo', 'soundcloud'];

export default function App() {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState(null);
  const [tab, setTab] = useState('mp4');
  const [cut, setCut] = useState({ on: false, a: 0, b: 0 });
  const [exact, setExact] = useState(false);
  const [jobs, setJobs] = useState({});
  const inputRef = useRef(null);
  const gen = useRef(0); // bumps on every new link so late progress from old jobs is ignored

  useEffect(() => { inputRef.current?.focus(); }, []);
  // Finished files are held in memory as blob URLs: release them when their row goes away.
  const blobs = useRef(new Set());
  useEffect(() => {
    const live = new Set(Object.values(jobs).map((j) => j?.url).filter(Boolean));
    for (const u of blobs.current) if (!live.has(u)) { URL.revokeObjectURL(u); blobs.current.delete(u); }
    for (const u of live) if (u.startsWith('blob:')) blobs.current.add(u);
  }, [jobs]);
  // Changing the clip makes finished results stale: reset those rows (running jobs keep going).
  useEffect(() => {
    setJobs((js) => Object.fromEntries(Object.entries(js).filter(([, j]) => j && j.stage !== 'done' && j.stage !== 'error')));
  }, [cut.on, cut.a, cut.b, exact]);

  const submit = async (e) => {
    e?.preventDefault();
    const link = url.trim();
    if (!link || busy) return;
    gen.current++;
    setBusy(true); setError(''); setInfo(null); setJobs({});
    try {
      const j = await getInfo(link);
      setInfo(j); setTab(j.video.length ? 'mp4' : 'mp3');
      setCut({ on: false, a: 0, b: j.duration || 0 }); setExact(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const paste = async () => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) setUrl(t);
    } catch { inputRef.current?.focus(); }
  };

  const start = useCallback((key, choice) => {
    const g = gen.current;
    const set = (patch) => {
      if (g !== gen.current) { if (patch.url?.startsWith('blob:')) URL.revokeObjectURL(patch.url); return; }
      setJobs((js) => ({ ...js, [key]: { ...js[key], ...patch } }));
    };
    set({ stage: 'queued', p: 0, msg: '', url: null, error: '' });
    const clip = cut.on ? { a: cut.a, b: cut.b } : null;
    runJob({ info, choice, cut: clip, exact, update: set }).catch((err) => {
      console.error(err);
      set({ stage: 'error', error: err.message || 'Failed.' });
      setTimeout(() => setJobs((js) => (js[key]?.stage === 'error' ? { ...js, [key]: undefined } : js)), 5000);
    });
  }, [info, cut, exact]);

  const frac = cut.on && info?.duration ? (cut.b - cut.a) / info.duration : 1;
  const clipSecs = cut.on ? cut.b - cut.a : info?.duration;

  return (
    <>
      <main>
        <header className="top">
          <div className="mark"><LogoMark />anydownload</div>
          <div className="tag">mp4 · mp3 · cut</div>
        </header>

        <h1>Paste a link.<br /><span>Get the file.</span></h1>
        <p className="sub">Any public video link — pick a resolution or audio format, or cut a clip. Conversion runs on your device.</p>

        <form className="url" onSubmit={submit} autoComplete="off">
          <input ref={inputRef} type="url" inputMode="url" placeholder="https://…" aria-label="Video link" spellCheck={false}
            value={url} onChange={(e) => { setUrl(e.target.value); setError(''); }} />
          {!url && <button type="button" className="ghost" onClick={paste}>paste</button>}
          <button className="go" disabled={!url.trim() || busy} aria-label="Fetch">{busy ? <Spinner /> : <ArrowIcon />}</button>
        </form>
        <div className="sites"><b>works with</b> {SITES.join(' · ')} · +1000</div>
        <div className="msg" role="alert" aria-live="polite">{error}</div>

        {info && (
          <section className="card">
            <div className="media">
              <div className="thumb" style={info.thumb ? { backgroundImage: `url("${thumbUrl(info.thumb)}")` } : undefined}>
                {info.duration ? <em>{dur(info.duration)}</em> : null}
              </div>
              <div className="meta">
                <div className="plat">{info.platform}</div>
                <div className="title">{info.title}</div>
                <div className="by">{info.uploader}</div>
              </div>
            </div>

            {info.duration > 1 && (
              <Cutter info={info} cut={cut} setCut={setCut} exact={exact} setExact={setExact} showExact={tab === 'mp4'} />
            )}

            <div className="seg" data-k={tab}>
              <span className="pill" />
              <button aria-pressed={tab === 'mp4'} onClick={() => setTab('mp4')} disabled={!info.video.length}>Video · mp4</button>
              <button aria-pressed={tab === 'mp3'} onClick={() => setTab('mp3')} disabled={!info.audio}>Audio</button>
            </div>

            <ul className="rows">
              {tab === 'mp4'
                ? info.video.map((o) => (
                  <Row key={o.key} job={jobs[o.key]} onClick={() => start(o.key, { type: 'video', opt: o })}
                    q={o.label} badge={badge(o.label)} detail={`${o.res}${o.fps ? ` · ${o.fps}fps` : ''}`}
                    size={o.size ? o.size * frac : 0} />
                ))
                : AUDIO_FORMATS.map((f) => (
                  <Row key={f.key} job={jobs[f.key]} onClick={() => start(f.key, { type: 'audio', fmt: f })}
                    q={f.label} detail={f.key === 'm4a' && info.audio?.aac ? 'AAC · original' : f.detail}
                    size={estimateAudio(f, info, clipSecs)} />
                ))}
            </ul>
            <p className="note">Converted in your browser with ffmpeg.wasm. The engine (~10 MB download) loads the first time it’s needed.</p>
          </section>
        )}
      </main>
      <footer><span>anydownload</span><span>for content you own or may save</span></footer>
    </>
  );
}

function Row({ q, badge, detail, size, job, onClick }) {
  const stage = job?.stage;
  const active = stage && stage !== 'done' && stage !== 'error';
  let text = detail;
  if (stage === 'queued') text = 'starting…';
  if (stage === 'download') text = `${Math.round((job.p || 0) * 100)}%${job.speed ? ` · ${mb(job.speed)}/s` : ''}`;
  if (stage === 'engine') text = 'loading engine…';
  if (stage === 'process') text = `${job.msg || 'converting'} ${Math.round((job.p || 0) * 100)}%`;
  if (stage === 'done') text = job.msg || 'saved · tap to save again';
  if (stage === 'error') text = job.error;

  const bar = stage === 'download' ? (job.p || 0) * 0.85 : stage === 'engine' ? 0.86 : stage === 'process' ? 0.86 + (job.p || 0) * 0.14 : stage === 'done' ? 1 : 0;

  const click = () => {
    if (active) return;
    if (stage === 'done' && job.url) {
      const a = document.createElement('a'); a.href = job.url; a.download = job.name; a.click();
      return;
    }
    onClick();
  };

  return (
    <li className={`row${active ? ' busy' : ''}${stage === 'done' ? ' done' : ''}${stage === 'error' ? ' fail' : ''}`} onClick={click}
      role="button" tabIndex={0} aria-busy={active || undefined} aria-label={`${q}${badge ? ' ' + badge : ''} ${detail || ''}`.trim()}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); click(); } }}>
      <span className="q">{q}{badge && <small>{badge}</small>}</span>
      <span className="d">{text}</span>
      <span className="s">{size ? '~' + mb(size) : ''}</span>
      <span className="ic">{active ? <Spinner small /> : stage === 'done' ? <CheckIcon /> : <DownIcon />}</span>
      <span className="bar" style={{ width: `${bar * 100}%`, opacity: stage === 'done' ? 0 : 1 }} />
    </li>
  );
}
