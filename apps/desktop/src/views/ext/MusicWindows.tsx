// Música extension windows: floating mini player, desktop widget and album-art wallpaper.
import { useEffect, useRef, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, Heart, Shuffle, Copy, MicVocal, Music2, ChevronDown, ChevronUp, X } from 'lucide-react';
import { native } from '../../lib/native.ts';
import { mods, useMod } from '../../lib/modules.ts';
import { useNowPlaying, usePosition, useLyrics, usePalette, lineAt, player, fmtTime, canFavorite, canShuffle, type NowPlaying } from '../../lib/music.ts';
import { useNativeHover, dragFrom, saveWin, Bars } from './shared.tsx';

export const MINI = { slim: { w: 340, h: 76 }, full: { w: 320, h: 492 } };

async function tauriWindow() {
  const m = await import('@tauri-apps/api/window');
  const d = await import('@tauri-apps/api/dpi');
  return { win: m.getCurrentWindow(), currentMonitor: m.currentMonitor, ...d };
}

const playing = (n: NowPlaying) => n.state === 'playing' || n.state === 'paused';

// ── Mini player ─────────────────────────────────────────────────────────
export function MiniPlayer() {
  const cfg = useMod('music');
  const np = useNowPlaying();
  const pos = usePosition(np);
  const [lyricsOn, setLyricsOn] = useState(false);
  const lyrics = useLyrics(np, cfg.lyrics && lyricsOn && !cfg.miniSlim);
  const hover = useNativeHover('miniplayer');
  const slim = cfg.miniSlim;

  // resize when switching slim ↔ full (keeps the top-left corner)
  useEffect(() => { tauriWindow().then(({ win, LogicalSize }) => win.setSize(new LogicalSize(slim ? MINI.slim.w : MINI.full.w, slim ? MINI.slim.h : MINI.full.h))); }, [slim]);

  // Tuck into a screen edge: drag it past the left/right edge and it hides leaving a sliver; hover slides it out.
  const tucked = useRef<null | 'left' | 'right'>(null);
  const ignore = useRef(0);
  const place = async (x: number, y: number) => { const { win, PhysicalPosition } = await tauriWindow(); ignore.current = Date.now(); await win.setPosition(new PhysicalPosition(Math.round(x), Math.round(y))); };
  const settle = async () => {
    const { win, currentMonitor } = await tauriWindow();
    const [p, s, mon] = await Promise.all([win.outerPosition(), win.outerSize(), currentMonitor()]);
    if (!mon) return;
    const L = mon.position.x, R = mon.position.x + mon.size.width, sf = mon.scaleFactor, peek = 14 * sf;
    if (p.x < L + 2) { tucked.current = 'left'; await place(L - s.width + peek, p.y); }
    else if (p.x + s.width > R - 2) { tucked.current = 'right'; await place(R - peek, p.y); }
    else { tucked.current = null; saveWin('miniplayer', { x: p.x / sf, y: p.y / sf }); }
  };
  useEffect(() => {
    let t: any;
    const off = tauriWindow().then(({ win }) => win.onMoved(() => {
      if (Date.now() - ignore.current < 400) return;
      clearTimeout(t); t = setTimeout(settle, 350);
    }));
    return () => { off.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (!tucked.current) return;
    (async () => {
      const { win, currentMonitor } = await tauriWindow();
      const [p, s, mon] = await Promise.all([win.outerPosition(), win.outerSize(), currentMonitor()]);
      if (!mon) return;
      const L = mon.position.x, R = mon.position.x + mon.size.width, sf = mon.scaleFactor, peek = 14 * sf;
      if (tucked.current === 'left') await place(hover ? L + 10 * sf : L - s.width + peek, p.y);
      else await place(hover ? R - s.width - 10 * sf : R - peek, p.y);
    })();
  }, [hover]);

  // two-finger swipe across the player skips tracks
  const swipe = useRef({ acc: 0, until: 0 });
  const onWheel = (e: React.WheelEvent) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Date.now() < swipe.current.until) return;
    swipe.current.acc += e.deltaX;
    if (Math.abs(swipe.current.acc) > 90) {
      swipe.current.acc > 0 ? player.next() : player.prev();
      native.haptic(1);
      swipe.current = { acc: 0, until: Date.now() + 700 };
    }
  };

  const has = playing(np);
  const extra = (
    <>
      {cfg.controls.lyrics && cfg.lyrics && !slim && <button className={lyricsOn ? 'on' : ''} title="Letra" onClick={() => setLyricsOn(!lyricsOn)}><MicVocal size={15} /></button>}
      {cfg.controls.favorite && canFavorite(np) && <button className={np.favorite ? 'on fav' : ''} title="Favoritar" onClick={() => player.favorite()}><Heart size={15} fill={np.favorite ? 'currentColor' : 'none'} /></button>}
      {cfg.controls.shuffle && canShuffle(np) && <button className={np.shuffle ? 'on' : ''} title="Aleatório" onClick={() => player.shuffle()}><Shuffle size={15} /></button>}
      {cfg.controls.copy && <button title="Copiar música e artista" onClick={() => navigator.clipboard.writeText(`${np.title} — ${np.artist}`)}><Copy size={15} /></button>}
    </>
  );

  if (slim) {
    return (
      <div className="mini slim" onMouseDown={dragFrom} onWheel={onWheel} onDoubleClick={() => mods.set('music', { miniSlim: false })}>
        <Art np={np} size={52} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="ellipsis mini-t">{has ? np.title : 'Nada tocando'}</div>
          <div className="ellipsis mini-a">{has ? np.artist : 'Toque algo no Música, Spotify ou YouTube Music'}</div>
          {has && <div className="mini-prog thin"><i style={{ width: `${np.duration ? (pos / np.duration) * 100 : 0}%` }} /></div>}
        </div>
        <div className="mini-ctl">
          <button onClick={() => player.toggle()}>{np.state === 'playing' ? <Pause size={18} /> : <Play size={18} />}</button>
          <button onClick={() => player.next()}><SkipForward size={16} /></button>
          <button className="dim" title="Player completo" onClick={() => mods.set('music', { miniSlim: false })}><ChevronDown size={15} /></button>
        </div>
      </div>
    );
  }

  const cur = lyrics && lyrics.length && lyrics[0].t >= 0 ? lineAt(lyrics, pos) : -1;
  return (
    <div className="mini full" onMouseDown={dragFrom} onWheel={onWheel}>
      <div className="mini-top">
        <button className="dim" title="Player fino" onClick={() => mods.set('music', { miniSlim: true })}><ChevronUp size={15} /></button>
        <span className="grow" />
        <button className="dim" title="Fechar mini player" onClick={() => mods.set('music', { miniPlayer: false })}><X size={15} /></button>
      </div>
      <div className="mini-stage">
        {lyricsOn && cfg.lyrics ? <Lyrics lines={lyrics} cur={cur} /> : <Art np={np} size={276} onClick={() => player.open()} />}
      </div>
      <div className="mini-t big ellipsis">{has ? np.title : 'Nada tocando'}</div>
      <div className="mini-a ellipsis">{has ? `${np.artist}${np.album ? ` — ${np.album}` : ''}` : 'Toque algo no Música, Spotify ou YouTube Music'}</div>
      <Progress np={np} pos={pos} />
      <div className="mini-ctl main">
        <button onClick={() => player.prev()}><SkipBack size={20} /></button>
        <button className="big" onClick={() => player.toggle()}>{np.state === 'playing' ? <Pause size={26} /> : <Play size={26} />}</button>
        <button onClick={() => player.next()}><SkipForward size={20} /></button>
      </div>
      <div className="mini-extra">{extra}</div>
    </div>
  );
}

function Lyrics({ lines, cur }: { lines: ReturnType<typeof useLyrics>; cur: number }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector('.on')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [cur]);
  if (lines === undefined || lines === null) return <div className="lyrics empty-l">{lines === null ? 'Procurando a letra…' : ''}</div>;
  if (!lines.length) return <div className="lyrics empty-l">Sem letra para esta música</div>;
  return <div className="lyrics no-drag" ref={box}>{lines.map((l, i) => <p key={i} className={i === cur ? 'on' : i < cur ? 'past' : ''} onClick={() => l.t >= 0 && player.seek(l.t)}>{l.text || '♪'}</p>)}</div>;
}

function Art({ np, size, onClick }: { np: NowPlaying; size: number; onClick?: () => void }) {
  return np.art
    ? <img className="mini-art" src={np.art} style={{ width: size, height: size }} onClick={onClick} draggable={false} />
    : <div className="mini-art ph" style={{ width: size, height: size }}><Music2 size={size / 3} /></div>;
}

function Progress({ np, pos }: { np: NowPlaying; pos: number }) {
  return (
    <div className="no-drag">
      <div className="mini-prog" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); player.seek(((e.clientX - r.left) / r.width) * np.duration); }}>
        <i style={{ width: `${np.duration ? (pos / np.duration) * 100 : 0}%` }} />
      </div>
      <div className="row mini-time"><span>{fmtTime(pos)}</span><span className="grow" /><span>-{fmtTime(np.duration - pos)}</span></div>
    </div>
  );
}

// ── Desktop widget ──────────────────────────────────────────────────────
export function MusicWidget() {
  const np = useNowPlaying();
  const pos = usePosition(np, 1000);
  const hover = useNativeHover('widget');
  const pal = usePalette(np.art);
  // pinch to resize (WebKit gesture events), square
  const base = useRef(0);
  useEffect(() => {
    const start = () => { base.current = window.innerWidth; };
    const change = async (e: any) => {
      const s = Math.round(Math.min(440, Math.max(150, base.current * e.scale)));
      const { win, LogicalSize } = await tauriWindow();
      await win.setSize(new LogicalSize(s, s));
      saveWin('widget', { s });
    };
    window.addEventListener('gesturestart', start);
    window.addEventListener('gesturechange', change);
    return () => { window.removeEventListener('gesturestart', start); window.removeEventListener('gesturechange', change); };
  }, []);
  useEffect(() => {
    const off = tauriWindow().then(({ win }) => win.onMoved(async ({ payload }) => { const sf = await win.scaleFactor(); saveWin('widget', { x: payload.x / sf, y: payload.y / sf }); }));
    return () => { off.then((f) => f()); };
  }, []);
  const has = playing(np);
  return (
    <div className={`widget ${hover ? 'hover' : ''}`} onMouseDown={dragFrom} style={{ ['--g' as any]: pal[0] }}>
      {np.art ? <img src={np.art} className="widget-art" draggable={false} /> : <div className="widget-art ph"><Music2 size={40} /></div>}
      <div className="widget-shade" />
      <div className="widget-info">
        <div className="row" style={{ gap: 6 }}>{has && <Bars playing={np.state === 'playing'} color="#fff" />}<span className="ellipsis" style={{ fontWeight: 650 }}>{has ? np.title : 'Nada tocando'}</span></div>
        <div className="ellipsis" style={{ opacity: 0.75, fontSize: 12 }}>{has ? np.artist : 'Música · Spotify · YouTube Music'}</div>
      </div>
      {has && (
        <div className="widget-ctl">
          <div className="widget-left">-{fmtTime(np.duration - pos)}</div>
          <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
            <button onClick={() => player.prev()}><SkipBack size={18} /></button>
            <button className="big" onClick={() => player.toggle()}>{np.state === 'playing' ? <Pause size={22} /> : <Play size={22} />}</button>
            <button onClick={() => player.next()}><SkipForward size={18} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Wallpaper ───────────────────────────────────────────────────────────
export function MusicWallpaper() {
  const cfg = useMod('music');
  const np = useNowPlaying();
  const pal = usePalette(np.art);
  const show = playing(np) && !!np.art;
  return (
    <div className={`wallpaper ${show ? 'on' : ''} ${cfg.backdrop}`} style={{ ['--c1' as any]: pal[0], ['--c2' as any]: pal[1], ['--c3' as any]: pal[2], ['--c4' as any]: pal[3] }}>
      {cfg.backdrop === 'classic'
        ? <div className="wp-blur" style={{ backgroundImage: np.art ? `url("${np.art}")` : undefined }} />
        : <div className="wp-mesh"><i /><i /><i /><i /></div>}
      <div className="wp-vignette" />
      {np.art && (
        <div className="wp-center">
          <img src={np.art} className="wp-art" />
          <div className="wp-title">{np.title}</div>
          <div className="wp-artist">{np.artist}</div>
        </div>
      )}
    </div>
  );
}
