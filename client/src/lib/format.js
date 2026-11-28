export const mb = (b) => !b ? '' : b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';

export const dur = (s) => {
  if (!s) return '';
  s = Math.round(s);
  const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};

export const fmtTime = (t) => {
  t = Math.max(0, t);
  const h = (t / 3600) | 0, m = ((t % 3600) / 60) | 0, s = t % 60;
  const r = Math.round(s * 10) / 10;
  const ss = (r < 10 ? '0' : '') + (r % 1 ? r.toFixed(1) : r.toFixed(0));
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

export const parseTime = (v) => {
  const p = String(v).trim().split(':').map(Number);
  if (!p.length || p.length > 3 || p.some((x) => Number.isNaN(x) || x < 0)) return null;
  return p.reduce((a, x) => a * 60 + x, 0);
};

export const badge = (label) => {
  const n = parseInt(label, 10);
  return n >= 2160 ? '4K' : n >= 1440 ? '2K' : n >= 720 ? 'HD' : '';
};
