// Ilha: a Dynamic-Island-style overlay around the notch (or a small pill on Macs without one).
// Compact: live activity in the "wings" beside the notch (recording, next meeting, music, volume).
// Hover: expands into a small dashboard (now playing + next event + quick actions | today's tasks);
// a two-finger horizontal swipe flips pages. Talos notifications drop down from it for a few seconds.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Video, Plus, Mic, AppWindow, Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Bell, Music2, Square, X, Monitor, MonitorPlay } from 'lucide-react';
import { timeOf } from '@talos/ui';
import { useData } from '../../lib/store.ts';
import { eventsBetween, dueOn, overdue, today, toggleTask, calendarColor } from '../../lib/data.ts';
import { onEvent } from '../../lib/api.ts';
import { native } from '../../lib/native.ts';
import { useMod } from '../../lib/modules.ts';
import { useNowPlaying, usePosition, player, fmtTime } from '../../lib/music.ts';
import { Checkbox } from '../../components/ui.tsx';
import { useNativeHover, Bars } from './shared.tsx';

const WING = 86;
const SHADOW = 18; // room for the expanded shadow (only then: a transparent margin would block clicks on the menu bar)

export function Island() {
  const cfg = useMod('island');
  const music = useMod('music');
  const [notch, setNotch] = useState({ has: false, w: 0, h: 32 });
  useEffect(() => { native.notchInfo().then((n) => n && setNotch({ has: n[0] === 1, w: n[1] || 0, h: Math.max(24, n[2] || 32) })); }, []);
  const np = useNowPlaying(cfg.music || music.enabled);
  const hover = useNativeHover('island');
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const [toast, setToast] = useState<{ title: string; body: string } | null>(null);
  const [vol, setVol] = useState<number | null>(null);
  const [rec, setRec] = useState<number | null>(null);
  const [recState, setRecState] = useState<RecState>({ state: 'idle', since: 0, acc: 0, screen: null });
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  // hover → expand (small delays so passing the mouse over the menu bar doesn't flicker it)
  // (leaving always collapses, also when it was opened with a click)
  useEffect(() => {
    if (hover && !cfg.hover) return;
    const t = setTimeout(() => setExpanded(hover), hover ? 120 : 320);
    return () => clearTimeout(t);
  }, [hover, cfg.hover]);
  const [picking, setPicking] = useState<{ id: number; name: string; main: boolean }[] | null>(null);
  useEffect(() => { if (!expanded) { setPage(0); setPicking(null); } }, [expanded]);
  const pickScreen = () => { native.screens().then((l) => setPicking(l)); };
  const recordScreen = (id: number) => { native.broadcast('recorder:cmd', `screen:${id}`); native.haptic(2); setPicking(null); };

  useEffect(() => {
    const offs = [
      native.listen<{ on: boolean; since: number }>('talos:recording', (p) => setRec(p.on ? p.since : null)),
      native.listen<string>('native:volume', (v) => { setVol(Number(v)); }),
      native.listen<RecState>('recorder:state', setRecState),
    ];
    const offEvt = onEvent((e) => { if (e.type === 'notify') setToast({ title: e.title, body: e.message }); });
    return () => { offs.forEach((p) => p.then((f) => f())); offEvt(); };
  }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4200); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (vol === null) return; const t = setTimeout(() => setVol(null), 1600); return () => clearTimeout(t); }, [vol]);

  const minute = Math.floor(now / 60000);
  const evts = useData(() => eventsBetween(new Date(Date.now() - 4 * 3600e3), new Date(Date.now() + 24 * 3600e3)).filter((e) => !e.all_day), [minute]);
  const next = evts.find((e) => new Date(e.end_at).getTime() > now);
  const startsIn = next ? (new Date(next.start_at).getTime() - now) / 60000 : Infinity;
  const tasks = useData(() => [...overdue(), ...dueOn(today())].slice(0, 6), []);

  // what the compact island shows, most urgent first
  const activity = vol !== null && cfg.volumeHud ? 'volume'
    : rec !== null && cfg.recording ? 'recording'
    : next && cfg.events && startsIn <= 10 && startsIn > -5 ? 'event'
    : np.state === 'playing' && cfg.music ? 'music' : null;

  const baseW = notch.has ? notch.w : 150;
  const H = notch.h;
  const mode: 'expanded' | 'toast' | 'compact' | 'idle' = expanded ? 'expanded' : toast && cfg.notifications ? 'toast' : activity ? 'compact' : 'idle';
  const shape = mode === 'expanded' ? { w: Math.max(baseW + 300, 580), h: H + 158 }
    : mode === 'toast' ? { w: Math.max(baseW + 200, 420), h: H + 58 }
    : mode === 'compact' ? { w: baseW + 2 * WING, h: H }
    : notch.has ? { w: baseW, h: H } : { w: 120, h: 9 };

  // Grow the window first and let CSS animate inside it; shrink it after the animation.
  const win = useRef({ w: 0, h: 0 });
  useEffect(() => {
    const pad = mode === 'expanded' || mode === 'toast' ? SHADOW : 0;
    const w = shape.w + pad * 2, h = shape.h + pad;
    const grow = { w: Math.max(w, win.current.w), h: Math.max(h, win.current.h) };
    win.current = grow;
    native.islandFrame(grow.w, grow.h);
    const t = setTimeout(() => { win.current = { w, h }; native.islandFrame(w, h); }, 420);
    return () => clearTimeout(t);
  }, [shape.w, shape.h, mode]);

  // Two-finger horizontal swipe flips the page: one flip per gesture (the trackpad keeps sending momentum events
  // for a while), and the default is cancelled so WebKit never scrolls or rubber-bands the island sideways.
  const islandEl = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode); modeRef.current = mode;
  useEffect(() => {
    const el = islandEl.current; if (!el) return;
    let acc = 0, flipped = false, idle = 0;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (modeRef.current !== 'expanded') return;
      clearTimeout(idle);
      idle = window.setTimeout(() => { acc = 0; flipped = false; }, 220); // gesture (and its momentum) is over
      if (flipped) return;
      acc += e.deltaX;
      if (Math.abs(acc) > 40) { const dir = acc > 0 ? 1 : -1; setPage((p) => Math.max(0, Math.min(1, p + dir))); flipped = true; native.haptic(1); }
    };
    // nothing in the island is meant to scroll: undo any scroll WebKit applies anyway
    const unscroll = (e: Event) => { const t = e.target as HTMLElement; if (t && t.scrollLeft) t.scrollLeft = 0; };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('scroll', unscroll, true);
    return () => { el.removeEventListener('wheel', onWheel); el.removeEventListener('scroll', unscroll, true); clearTimeout(idle); };
  }, []);

  const radius = mode === 'expanded' ? 30 : mode === 'toast' ? 24 : notch.has ? Math.min(14, H / 2) : H / 2;
  return (
    <div className="island-root">
      <div ref={islandEl} className={`island ${mode}`} style={{ width: shape.w, height: shape.h, borderRadius: `0 0 ${radius}px ${radius}px` }}
        onClick={() => { if (mode !== 'expanded') setExpanded(true); }}
>
        {mode === 'compact' && (
          <div className="isl-compact" style={{ height: H }}>
            <div className="wing l">
              {activity === 'recording' && <span className="rec-dot" />}
              {activity === 'event' && <Calendar size={16} style={{ color: next ? calendarColor(next.calendar_id) : undefined }} />}
              {activity === 'music' && (np.art ? <img src={np.art} className="isl-art" /> : <Music2 size={16} />)}
              {activity === 'volume' && (vol === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />)}
            </div>
            <div style={{ width: notch.has ? baseW : 8, flex: 'none' }} />
            <div className="wing r">
              {activity === 'recording' && <span className="isl-red">{fmtTime((now - (rec ?? now)) / 1000)}</span>}
              {activity === 'event' && <span>{startsIn <= 0.5 ? 'agora' : `${Math.ceil(startsIn)} min`}</span>}
              {activity === 'music' && <Bars playing />}
              {activity === 'volume' && <div className="isl-vol"><i style={{ width: `${Math.round((vol ?? 0) * 100)}%` }} /></div>}
            </div>
          </div>
        )}
        {mode === 'toast' && toast && (
          <div className="isl-toast" style={{ paddingTop: H }}>
            <Bell size={18} />
            <div className="grow"><div className="ellipsis" style={{ fontWeight: 600 }}>{toast.title}</div><div className="ellipsis isl-dim">{toast.body}</div></div>
          </div>
        )}
        {mode === 'expanded' && (
          <div className="isl-exp" style={{ paddingTop: H + 6 }}>
            <div className="isl-tabs" style={{ height: H, width: `calc(50% - ${baseW / 2 + 12}px)` }}>
              {['Agora', 'Hoje'].map((t, i) => (
                <button key={t} className={page === i ? 'on' : ''} onClick={(e) => { e.stopPropagation(); setPage(i); native.haptic(1); }}>{t}</button>
              ))}
            </div>
            <div className="isl-pages" style={{ transform: `translateX(${-page * 100}%)` }}>
              <div className="isl-page">
                {picking ? (
                  <div className="isl-now" style={{ display: 'block' }}>
                    <div className="row" style={{ marginBottom: 10 }}>
                      <div className="isl-h" style={{ margin: 0 }}>Gravar qual tela?</div>
                      <span className="isl-dim" style={{ fontSize: 12, marginLeft: 8 }}>tela + som do computador + microfone</span>
                      <button className="isl-x" style={{ marginLeft: 'auto' }} onClick={() => setPicking(null)}><X size={14} /></button>
                    </div>
                    <div className="isl-screens">
                      {picking.map((sc) => <button key={sc.id} onClick={() => recordScreen(sc.id)}><Monitor size={22} />{sc.name}{sc.main ? ' · principal' : ''}</button>)}
                      {!picking.length && <span className="isl-dim">Nenhum monitor encontrado.</span>}
                    </div>
                  </div>
                ) : <NowPage np={np} showMusic={cfg.music || music.enabled} next={next} startsIn={startsIn} taskCount={tasks.length} rec={recState} now={now} onScreen={pickScreen} />}
              </div>
              <div className="isl-page">
                <div className="isl-h">Hoje</div>
                {tasks.length ? tasks.map((t) => (
                  <div key={t.id} className="isl-task"><Checkbox done={false} priority={t.priority} onToggle={() => { native.haptic(2); toggleTask(t); }} /><span className="ellipsis">{t.title}</span>
                    {t.due_date && t.due_date < today() && <span className="isl-red" style={{ marginLeft: 'auto', fontSize: 11 }}>atrasada</span>}</div>
                )) : <div className="isl-dim" style={{ padding: 12 }}>Tudo em dia ✨</div>}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type RecState = { state: 'idle' | 'recording' | 'paused' | 'saving'; since: number; acc: number; screen: string | null };
const recCmd = (c: 'stop' | 'pause' | 'cancel') => { native.broadcast('recorder:cmd', c); native.haptic(1); };

function RecCard({ rec, now }: { rec: RecState; now: number }) {
  const secs = (rec.acc + (rec.state === 'recording' ? now - rec.since : 0)) / 1000;
  return (
    <div className="isl-card isl-rec">
      <div className="row" style={{ gap: 8 }}>
        <span className="rec-dot" style={rec.state === 'paused' ? { animation: 'none', opacity: .4 } : undefined} />
        <span style={{ fontWeight: 600 }}>{rec.state === 'saving' ? 'Salvando…' : rec.state === 'paused' ? 'Pausado' : 'Gravando'}</span>
        <span className="isl-red" style={{ marginLeft: 'auto', fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{fmtTime(secs)}</span>
      </div>
      <div className="isl-dim" style={{ fontSize: 12 }}>{rec.screen ? <><Monitor size={12} style={{ verticalAlign: -2 }} /> áudio + tela ({rec.screen})</> : 'áudio'}</div>
      {rec.state !== 'saving' && (
        <div className="isl-ctl" style={{ justifyContent: 'center', gap: 10 }}>
          <button onClick={() => recCmd('pause')} title={rec.state === 'paused' ? 'Continuar' : 'Pausar'}>{rec.state === 'paused' ? <Play size={16} /> : <Pause size={16} />}</button>
          <button className="isl-stop" onClick={() => recCmd('stop')}><Square size={13} />Salvar</button>
          <button onClick={() => recCmd('cancel')} title="Descartar"><X size={16} /></button>
        </div>
      )}
    </div>
  );
}

function NowPage({ np, showMusic, next, startsIn, taskCount, rec, now, onScreen }: { np: ReturnType<typeof useNowPlaying>; showMusic: boolean; next: any; startsIn: number; taskCount: number; rec: RecState; now: number; onScreen: () => void }) {
  const pos = usePosition(np);
  const date = useMemo(() => new Date(), []);
  const hasMusic = showMusic && np.state !== 'none' && np.state !== 'stopped' && np.title;
  return (
    <div className="isl-now">
      {rec.state !== 'idle' ? <RecCard rec={rec} now={now} /> : <div className="isl-card">
        {hasMusic ? (
          <>
            <div className="row" style={{ gap: 10 }}>
              {np.art ? <img src={np.art} className="isl-art big" onClick={() => player.open()} /> : <div className="isl-art big ph"><Music2 size={22} /></div>}
              <div className="grow"><div className="ellipsis" style={{ fontWeight: 600 }}>{np.title}</div><div className="ellipsis isl-dim">{np.artist}</div></div>
            </div>
            <div className="isl-prog" onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); player.seek(((e.clientX - r.left) / r.width) * np.duration); }}>
              <i style={{ width: `${np.duration ? (pos / np.duration) * 100 : 0}%` }} />
            </div>
            <div className="isl-ctl">
              <span className="isl-dim">{fmtTime(pos)}</span>
              <button onClick={() => player.prev()}><SkipBack size={16} /></button>
              <button className="big" onClick={() => player.toggle()}>{np.state === 'playing' ? <Pause size={20} /> : <Play size={20} />}</button>
              <button onClick={() => player.next()}><SkipForward size={16} /></button>
              <span className="isl-dim">-{fmtTime(np.duration - pos)}</span>
            </div>
          </>
        ) : (
          <div style={{ padding: '6px 4px' }}>
            <div style={{ font: '700 34px var(--font-display)', letterSpacing: '-.02em' }}>{new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>
            <div className="isl-dim">{cap(date.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
          </div>
        )}
      </div>}
      <div className="isl-side">
        {next ? (
          <div className="isl-evt">
            <span className="bar" style={{ background: calendarColor(next.calendar_id) }} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 600 }}>{next.title}</div>
              <div className="isl-dim">{startsIn <= 0 ? 'agora' : startsIn < 60 ? `em ${Math.ceil(startsIn)} min` : timeOf(next.start_at)} · {timeOf(next.start_at)}–{timeOf(next.end_at)}</div>
            </div>
            {next.meeting_url && <button className="isl-join" onClick={() => native.openUrl(next.meeting_url)}><Video size={13} />Entrar</button>}
          </div>
        ) : <div className="isl-evt isl-dim">Sem eventos nas próximas horas</div>}
        <div className="isl-dim" style={{ fontSize: 12, padding: '2px 4px' }}>{taskCount ? `${taskCount} tarefa${taskCount > 1 ? 's' : ''} para hoje · aba Hoje` : 'Nenhuma tarefa pendente hoje'}</div>
        <div className="isl-actions">
          <button onClick={() => native.toggleLauncher()}><Plus size={15} />Capturar</button>
          <button onClick={() => native.openMain('record')}><Mic size={15} />Áudio</button>
          {rec.state === 'idle' && <button onClick={onScreen}><MonitorPlay size={15} />Tela</button>}
          <button onClick={() => native.openMain('today')} title="Abrir o Talos"><AppWindow size={15} /></button>
        </div>
      </div>
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
