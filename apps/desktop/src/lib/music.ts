// Now playing (Apple Music / Spotify / YouTube Music tab / anything in the system now-playing) shared by the island, mini player, widget and wallpaper.
// The Mac pushes changes (distributed notifications → `native:music`); a slow poll corrects drift
// after seeks done in the player itself. Position is interpolated locally between samples.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { native } from './native.ts';
import { mods } from './modules.ts';

export interface NowPlaying {
  source: 'music' | 'spotify' | 'ytmusic' | 'system' | null; state: 'playing' | 'paused' | 'stopped' | 'none';
  title: string; artist: string; album: string; duration: number; position: number; id: string;
  favorite: boolean; shuffle: boolean; art: string | null; artKey: string; at: number;
  /** Bundle id of the app playing (system / ytmusic); hint = what to turn on for more controls. */
  app?: string; hint?: string;
  /** YouTube video id of the YouTube Music tab (system source), for a large cover. */
  ytVideo?: string;
}

/** Who is playing, for labels. */
export function sourceName(n: NowPlaying): string {
  if (n.source === 'spotify') return 'Spotify';
  if (n.source === 'music') return 'Música';
  if (n.source === 'ytmusic') return 'YouTube Music';
  const a = n.app ?? '';
  return a.includes('Chrome') ? 'Chrome' : a.includes('Safari') ? 'Safari' : a.includes('brave') ? 'Brave' : a.includes('edgemac') ? 'Edge' : a.includes('QuickTime') ? 'QuickTime' : a.includes('podcasts') ? 'Podcasts' : 'Tocando agora';
}
/** Like/shuffle only exist where the player exposes them. */
export const canFavorite = (n: NowPlaying) => n.source === 'music' || n.source === 'ytmusic';
export const canShuffle = (n: NowPlaying) => n.source === 'music' || n.source === 'spotify' || n.source === 'ytmusic';
const EMPTY: NowPlaying = { source: null, state: 'none', title: '', artist: '', album: '', duration: 0, position: 0, id: '', favorite: false, shuffle: false, art: null, artKey: '', at: 0 };

let np: NowPlaying = EMPTY;
const subs = new Set<() => void>();
let started = false;
let artFor = '';

function set(next: NowPlaying) { np = next; subs.forEach((f) => f()); }

// ── large covers ──────────────────────────────────────────────────────────
// Browsers hand macOS a 120 px cover, too small for the mini player. When "Capas em alta" is on, look
// for the same song on the iTunes Search API (exact title + artist only), else use the YouTube video's
// large thumbnail (the player crops it to a square). Deezer is asked first: it also has mixtapes and
// underground releases the iTunes store lacks. Only the song name and artist leave the Mac.
const hiCache = new Map<string, string | null>();
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\(.*?\)|\[.*?\]/g, '').replace(/\b(feat|ft)\.?\b.*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const loads = (src: string, min: number) => new Promise<boolean>((ok) => {
  const i = new Image(); i.onload = () => ok(i.naturalWidth >= min); i.onerror = () => ok(false); i.src = src;
});
/** Deezer's API sends no CORS headers, so it is called as JSONP. */
function deezer(q: string): Promise<any> {
  return new Promise((ok) => {
    const cb = `__dz${Date.now()}${Math.random().toString(36).slice(2)}`;
    const el = document.createElement('script');
    const done = (v: any) => { delete (window as any)[cb]; el.remove(); clearTimeout(t); ok(v); };
    const t = setTimeout(() => done(null), 6000);
    (window as any)[cb] = done;
    el.onerror = () => done(null);
    el.src = `https://api.deezer.com/search?${new URLSearchParams({ q, output: 'jsonp', callback: cb, limit: '15' })}`;
    document.head.appendChild(el);
  });
}

async function hiResArt(s: NowPlaying): Promise<string | null> {
  const key = `${s.artist}|${s.title}|${s.ytVideo ?? ''}`;
  if (hiCache.has(key)) return hiCache.get(key)!;
  hiCache.set(key, null);
  let out: string | null = null;
  const t = norm(s.title), a = norm(s.artist.split(/,|&| x | e /)[0] ?? s.artist);
  const same = (title: string, artist: string) => norm(title) === t && !!a && (norm(artist).includes(a) || a.includes(norm(artist)));
  try {
    const r = await deezer(`${s.artist} ${s.title}`);
    const hit = r?.data?.find((x: any) => same(x.title ?? '', x.artist?.name ?? ''));
    if (hit?.album?.cover_xl) out = hit.album.cover_xl;
  } catch { /* offline */ }
  if (!out) try {
    const q = new URLSearchParams({ term: `${s.artist} ${s.title}`, entity: 'song', limit: '15' });
    const r = await fetch(`https://itunes.apple.com/search?${q}`).then((x) => (x.ok ? x.json() : null));
    const hit = r?.results?.find((x: any) => same(x.trackName ?? '', x.artistName ?? ''));
    if (hit?.artworkUrl100) out = String(hit.artworkUrl100).replace(/\/\d+x\d+bb\./, '/1000x1000bb.');
  } catch { /* offline */ }
  if (!out && s.ytVideo) {
    const yt = `https://i.ytimg.com/vi/${s.ytVideo}/maxresdefault.jpg`;
    if (await loads(yt, 400)) out = yt; // a missing maxres answers with a 120 px placeholder
  }
  hiCache.set(key, out);
  return out;
}
const wantsHiRes = (s: NowPlaying) => s.source === 'system' && !!s.title && mods.get('music').hiResArt;

async function ingest(raw: string | undefined) {
  if (!raw) return;
  let s: any;
  try { s = JSON.parse(raw); } catch { return; }
  if (!s || s.state === 'none' || s.state === 'stopped') { set({ ...EMPTY, state: s?.state ?? 'none' }); return; }
  const keep = s.artKey === np.artKey ? np.art : null;
  set({ ...EMPTY, ...s, art: s.artUrl || keep, at: Date.now() });
  const hiKey = `${s.artist}|${s.title}|${s.ytVideo ?? ''}`;
  if (hiCache.get(hiKey)) { set({ ...np, art: hiCache.get(hiKey)! }); return; }
  if (!s.artUrl && s.artKey !== artFor) {
    artFor = s.artKey;
    const art = await native.musicArtwork();
    if (artFor === s.artKey && art && !hiCache.get(hiKey)) set({ ...np, art });
  }
  if (wantsHiRes(np)) {
    const big = await hiResArt(np);
    if (big && np.title === s.title && np.artist === s.artist) set({ ...np, art: big });
  }
}

const poll = () => native.musicState().then(ingest);

function start() {
  if (started) return;
  started = true;
  native.listen<string>('native:music', ingest);
  void poll();
  // Only while something plays: corrects the position after seeks made in the player app.
  setInterval(() => { if (np.state === 'playing' && document.visibilityState === 'visible') void poll(); }, 5000);
}

export function useNowPlaying(enabled = true): NowPlaying {
  if (enabled) start();
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => (enabled ? np : EMPTY));
}

/** Current position in seconds, ticking while playing. */
export function usePosition(n: NowPlaying, everyMs = 500): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (n.state !== 'playing') return;
    const t = setInterval(() => tick((x) => x + 1), everyMs);
    return () => clearInterval(t);
  }, [n.state, n.at, everyMs]);
  return n.state === 'playing' ? Math.min(n.duration || Infinity, n.position + (Date.now() - n.at) / 1000) : n.position;
}

export const player = {
  toggle: () => { set({ ...np, state: np.state === 'playing' ? 'paused' : 'playing', position: currentPos(), at: Date.now() }); return native.musicCommand('toggle'); },
  next: () => native.musicCommand('next'),
  prev: () => native.musicCommand('prev'),
  seek: (s: number) => { set({ ...np, position: s, at: Date.now() }); return native.musicCommand('seek', s); },
  favorite: () => { set({ ...np, favorite: !np.favorite }); return native.musicCommand('favorite'); },
  shuffle: () => { set({ ...np, shuffle: !np.shuffle }); return native.musicCommand('shuffle'); },
  open: () => native.musicCommand('open'),
};
const currentPos = () => (np.state === 'playing' ? np.position + (Date.now() - np.at) / 1000 : np.position);

export const fmtTime = (s: number) => { if (!isFinite(s) || s < 0) s = 0; const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };

// ── lyrics (LRCLIB, only when the user turned on online lyrics) ───────────
export interface LyricLine { t: number; text: string }
const lyricCache = new Map<string, LyricLine[] | null>();

function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const line of lrc.split('\n')) {
    const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
    if (m) out.push({ t: Number(m[1]) * 60 + Number(m[2]), text: m[3].trim() });
  }
  return out;
}

export function useLyrics(n: NowPlaying, enabled: boolean): LyricLine[] | null | undefined {
  const key = `${n.artist}|${n.title}`;
  const [, bump] = useState(0);
  useEffect(() => {
    if (!enabled || !n.title || lyricCache.has(key)) return;
    lyricCache.set(key, null);
    const q = new URLSearchParams({ track_name: n.title, artist_name: n.artist, album_name: n.album, duration: String(Math.round(n.duration)) });
    fetch(`https://lrclib.net/api/get?${q}`).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d?.syncedLyrics) lyricCache.set(key, parseLrc(d.syncedLyrics));
      else if (d?.plainLyrics) lyricCache.set(key, d.plainLyrics.split('\n').map((text: string) => ({ t: -1, text })));
      bump((x) => x + 1);
    }).catch(() => bump((x) => x + 1));
  }, [key, enabled]);
  if (!enabled || !n.title) return undefined;
  return lyricCache.get(key);
}

export const lineAt = (lines: LyricLine[], pos: number) => { let i = -1; for (let k = 0; k < lines.length; k++) { if (lines[k].t >= 0 && lines[k].t <= pos + 0.25) i = k; } return i; };

// ── palette from the cover (Modern backdrop, widget glow) ──────────────────
const paletteCache = new Map<string, string[]>();
export function usePalette(src: string | null): string[] {
  const [p, setP] = useState<string[]>(() => (src && paletteCache.get(src)) || FALLBACK);
  useEffect(() => {
    if (!src) { setP(FALLBACK); return; }
    if (paletteCache.has(src)) { setP(paletteCache.get(src)!); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 32;
        const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0, 32, 32);
        const d = ctx.getImageData(0, 0, 32, 32).data;
        const buckets = new Map<string, { n: number; r: number; g: number; b: number; sat: number }>();
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const sat = max ? (max - min) / max : 0;
          const k = `${r >> 5}-${g >> 5}-${b >> 5}`;
          const e = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0, sat: 0 };
          e.n++; e.r += r; e.g += g; e.b += b; e.sat += sat; buckets.set(k, e);
        }
        const cols = [...buckets.values()].sort((a, b) => b.n * (0.4 + b.sat / b.n) - a.n * (0.4 + a.sat / a.n)).slice(0, 4)
          .map((e) => `rgb(${Math.round(e.r / e.n)}, ${Math.round(e.g / e.n)}, ${Math.round(e.b / e.n)})`);
        while (cols.length < 4) cols.push(FALLBACK[cols.length]);
        paletteCache.set(src, cols); setP(cols);
      } catch { setP(FALLBACK); }
    };
    img.onerror = () => setP(FALLBACK);
    img.src = src;
  }, [src]);
  return p;
}
const FALLBACK = ['#F2542D', '#7C3AED', '#0EA5E9', '#111827'];
