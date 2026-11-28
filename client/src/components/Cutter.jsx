import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtTime, parseTime } from '../lib/format.js';

let ytApi = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!ytApi) {
    ytApi = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.append(s);
    });
  }
  return ytApi;
}

export default function Cutter({ info, cut, setCut, exact, setExact, showExact }) {
  const D = info.duration;
  const trk = useRef(null);
  const holder = useRef(null);
  const player = useRef(null);
  const drag = useRef(null);
  const [playhead, setPlayhead] = useState(null);
  const youtubeId = /youtube/i.test(info.platform) && info.id;

  const bars = useMemo(() => Array.from({ length: 72 }, (_, i) =>
    0.28 + 0.55 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.37 + 1)) + 0.17 * Math.abs(Math.sin(i * 5.3))), []);

  // YouTube preview player
  useEffect(() => {
    if (!cut.on || !youtubeId) return;
    let alive = true;
    loadYouTubeApi().then((YT) => {
      if (!alive || !holder.current) return;
      const el = document.createElement('div'); // YT replaces this node; keep it outside React's tree
      holder.current.append(el);
      player.current = new YT.Player(el, { videoId: youtubeId, playerVars: { playsinline: 1, rel: 0, modestbranding: 1 } });
    });
    return () => {
      alive = false;
      try { player.current?.destroy(); } catch { /* ignore */ }
      player.current = null;
      setPlayhead(null);
    };
  }, [cut.on, youtubeId]);

  // playhead + stop at clip end
  const cutRef = useRef(cut);
  cutRef.current = cut;
  useEffect(() => {
    const t = setInterval(() => {
      const p = player.current;
      if (!p?.getCurrentTime) return;
      const now = p.getCurrentTime();
      setPlayhead(now);
      if (cutRef.current.on && p.getPlayerState?.() === 1 && now >= cutRef.current.b) p.pauseVideo();
    }, 150);
    return () => clearInterval(t);
  }, []);

  const set = (h, t) => setCut((c) => {
    t = Math.round(Math.min(Math.max(t, 0), D) * 10) / 10;
    return h === 'a' ? { ...c, a: Math.min(t, c.b - 1) } : { ...c, b: Math.max(t, c.a + 1) };
  });
  const at = (e) => { const r = trk.current.getBoundingClientRect(); return Math.round(((e.clientX - r.left) / r.width) * D); };
  const down = (e) => {
    const t = at(e);
    drag.current = e.target.dataset.h || (Math.abs(t - cut.a) < Math.abs(t - cut.b) ? 'a' : 'b');
    trk.current.setPointerCapture(e.pointerId);
    set(drag.current, t);
  };
  const move = (e) => drag.current && set(drag.current, at(e));
  const up = () => {
    if (drag.current && player.current?.seekTo) player.current.seekTo(drag.current === 'a' ? cut.a : cut.b, true);
    drag.current = null;
  };
  const mark = (m) => {
    const p = player.current;
    if (!p?.getCurrentTime) return;
    if (m === 'p') { p.seekTo(cut.a, true); p.playVideo(); } else set(m, p.getCurrentTime());
  };

  const A = (cut.a / D) * 100, B = (cut.b / D) * 100;
  return (
    <div className={`cut${cut.on ? ' on' : ''}`}>
      <div className="cut-head" onClick={() => setCut((c) => ({ ...c, on: !c.on }))}>
        <div><b>Cut a clip</b><span>{cut.on ? `${fmtTime(cut.a)} → ${fmtTime(cut.b)}` : 'full video'}</span></div>
        <button className="sw" role="switch" aria-checked={cut.on} aria-label="Cut a clip" />
      </div>
      {cut.on && (
        <div className="cut-body">
          {youtubeId && <div className="player" ref={holder} />}
          <div className="track" ref={trk} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            <div className="bars">{bars.map((v, i) => <i key={i} style={{ height: `${(v * 100).toFixed(0)}%` }} />)}</div>
            <div className="sel" style={{ left: `${A}%`, width: `${B - A}%` }} />
            {playhead != null && <div className="ph" style={{ left: `${(playhead / D) * 100}%` }} />}
            <div className="h" data-h="a" style={{ left: `${A}%` }} aria-label="Clip start" />
            <div className="h" data-h="b" style={{ left: `${B}%` }} aria-label="Clip end" />
          </div>
          <div className="times">
            <TimeInput value={cut.a} onSet={(t) => set('a', t)} label="Start time" />
            <span>→</span>
            <TimeInput value={cut.b} onSet={(t) => set('b', t)} label="End time" />
            <span className="len">{fmtTime(cut.b - cut.a)}</span>
          </div>
          {youtubeId && (
            <div className="marks">
              <button onClick={() => mark('a')}>⇤ start here</button>
              <button onClick={() => mark('p')}>▶ play clip</button>
              <button onClick={() => mark('b')}>end here ⇥</button>
            </div>
          )}
          {showExact && (
            <label className="exact">
              <input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} />
              <span><b>Exact frames</b> re-encodes the video. Slower; best for short clips. Off = instant cut at the nearest keyframe.</span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}

function TimeInput({ value, onSet, label }) {
  const [text, setText] = useState(fmtTime(value));
  const [focus, setFocus] = useState(false);
  useEffect(() => { if (!focus) setText(fmtTime(value)); }, [value, focus]);
  const commit = () => { const t = parseTime(text); if (t != null) onSet(t); else setText(fmtTime(value)); };
  return (
    <input value={text} aria-label={label} inputMode="decimal" onFocus={() => setFocus(true)}
      onChange={(e) => setText(e.target.value)} onBlur={() => { setFocus(false); commit(); }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
  );
}
