// Audio capture on the Mac. Recording is native (AVCapture, see AudioRecorder.swift): it opens only the chosen
// mic, the Mac's own by default. WebKit's getUserMedia opened the system default input first, and with a
// Bluetooth headset that flips it into call mode (muffled recording, everything else you hear goes quiet).
// The file is uploaded to the daemon like a phone upload; the Mac transcribes it with whisper.cpp.
// Optionally a display is recorded alongside (ScreenRecorder.swift) into ~/Movies/Talos.
import { useEffect, useRef, useState } from 'react';
import { Mic, Square, X, Pause, Play, Monitor, ChevronDown, Check, Volume2 } from 'lucide-react';
import { keyBetween, upsert, uuidv7 } from '@talos/core';
import { mutate, ordCmp, rows } from '../lib/store.ts';
import type { Block } from '../lib/data.ts';
import { createNote } from '../lib/data.ts';
import { uploadFile } from '../lib/api.ts';
import { appendAudioBlock, fmtDur } from './BlockEditor.tsx';
import { ui } from '../lib/ui-state.ts';
import { native, isTauri } from '../lib/native.ts';

const MIC_KEY = 'talos.mic'; // device id, or '' for auto (the Mac's mic)
// Also record the computer's sound: off unless turned on in the recorder menu ('1'). It is captured with
// ScreenCaptureKit, so macOS shows it as a screen recording; a plain audio note shouldn't look like one.
const SYS_KEY = 'talos.rec.system2';
const withSystem = () => localStorage.getItem(SYS_KEY) === '1';
// Keep the Mac's own mic as the system's default input when a Bluetooth headset connects (on unless '0').
const KEEP_KEY = 'talos.keepMacMic';
export const keepMacMic = () => localStorage.getItem(KEEP_KEY) !== '0';

type Screen = { id: number; name: string; main: boolean };
type MicDev = { id: string; name: string; bluetooth: boolean; builtin: boolean };

/** Adds a callout block at the end of a note. */
async function appendNoteText(noteId: string, text: string) {
  const last = rows<Block>('blocks').filter((b) => b.note_id === noteId && !b.parent_id).sort(ordCmp).at(-1);
  await mutate([upsert('blocks', uuidv7(), { note_id: noteId, parent_id: null, ord: keyBetween(last?.ord ?? null, null), type: 'callout', content: JSON.stringify({ text }), ref_type: null, ref_id: null })]);
}

export function Recorder() {
  const [target, setTarget] = useState<{ noteId?: string; blockId?: string; folderId?: string | null } | null>(null);
  const [state, setState] = useState<'idle' | 'recording' | 'paused' | 'saving'>('idle');
  const [ms, setMs] = useState(0);
  const [levels, setLevels] = useState<number[]>(Array(28).fill(2));
  const active = useRef(false);
  const paused = useRef(false);
  const started = useRef(0);
  const acc = useRef(0);
  const timer = useRef(0);
  const starting = useRef(false);
  const [menu, setMenu] = useState(false);
  const [mics, setMics] = useState<MicDev[]>([]);
  const [micId, setMicId] = useState('');
  const [screens, setScreens] = useState<Screen[]>([]);
  const [screen, setScreen] = useState<Screen | null>(null);
  const screenRef = useRef<Screen | null>(null);

  // tell the island (and any other window) what the recorder is doing
  useEffect(() => {
    native.broadcast('recorder:state', { state, since: started.current, acc: acc.current, screen: screen?.name ?? null });
  }, [state, screen]);
  // the island's buttons
  const cmds = useRef({ stop: () => {}, pause: () => {}, cancel: () => {}, screen: (_id: number) => {} });
  useEffect(() => {
    // 'stop' | 'pause' | 'cancel' | 'screen:<displayId>' (island: record that display + computer sound + mic)
    const off = native.listen<string>('recorder:cmd', (c) => {
      if (c.startsWith('screen:')) cmds.current.screen(Number(c.slice(7)));
      else (cmds.current as any)[c]?.();
    });
    return () => { off.then((f) => f()); };
  }, []);

  useEffect(() => {
    // Only the window event: the "record" route from the launcher/tray already becomes `record:start` in App.
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      if (active.current || starting.current) return;
      setTarget(d); start({ askScreen: !!d.askScreen });
    };
    window.addEventListener('record:start', h);
    return () => window.removeEventListener('record:start', h);
  }, []);

  async function start(opts: { screenId?: number; askScreen?: boolean } = {}) {
    if (active.current || starting.current) return;
    if (!isTauri) { ui.toast('A gravação de áudio funciona no app do Mac.'); return; }
    starting.current = true;
    try {
      const err = await native.micStart(localStorage.getItem(MIC_KEY) ?? '', withSystem() || opts.screenId != null);
      if (err) { ui.toast(err); setTarget(null); return; }
      active.current = true; paused.current = false;
      acc.current = 0; started.current = Date.now();
      setState('recording'); ui.setRecording(true); native.haptic(0);
      native.micCurrent().then((id) => setMicId(id ?? ''));
      native.micSystemNote().then((n) => n && ui.toast(n));
      if (opts.screenId != null) {
        const sc = (await native.screens()).find((x) => x.id === opts.screenId);
        if (sc) await toggleScreen(sc);
      } else if (opts.askScreen) openMenu();
      timer.current = window.setInterval(async () => {
        const lv = paused.current ? 0 : await native.micLevel();
        setLevels((l) => [...l.slice(1), Math.max(2, Math.min(30, lv * 30))]);
        setMs(acc.current + (paused.current ? 0 : Date.now() - started.current));
      }, 80);
    } finally { starting.current = false; }
  }

  const pause = () => {
    if (!active.current) return;
    if (!paused.current) { native.micPause(true); acc.current += Date.now() - started.current; paused.current = true; setState('paused'); }
    else { native.micPause(false); started.current = Date.now(); paused.current = false; setState('recording'); }
  };

  async function toggleScreen(sc: Screen | null) {
    setMenu(false);
    if (screenRef.current) { const prev = screenRef.current; screenRef.current = null; setScreen(null); await finishScreen(prev); }
    if (!sc) return;
    const err = await native.screenStart(sc.id);
    if (err) { ui.toast(err); return; }
    screenRef.current = sc; setScreen(sc);
  }
  async function finishScreen(sc: Screen, noteId?: string) {
    const path = await native.screenStop();
    if (!path) return;
    if (noteId) await appendNoteText(noteId, `🎬 Gravação de tela (${sc.name}): ${path.split('/').pop()} — em Filmes › Talos`);
    ui.toast('Gravação de tela salva em Filmes › Talos.');
    native.quickLook(path);
  }
  function openMenu() {
    if (menu) { setMenu(false); return; }
    setMenu(true);
    native.screens().then((l) => setScreens(l ?? []));
    native.micList().then(setMics);
  }
  function switchMic(id: string) {
    localStorage.setItem(MIC_KEY, id); setMenu(false);
    ui.toast('Microfone escolhido. Vale a partir da próxima gravação.');
  }

  const cleanup = () => { clearInterval(timer.current); active.current = false; paused.current = false; ui.setRecording(false); setMs(0); setLevels(Array(28).fill(2)); };
  const cancel = () => {
    if (!active.current) return;
    native.micStop(false); cleanup(); setState('idle'); setTarget(null); setMenu(false);
    if (screenRef.current) { screenRef.current = null; setScreen(null); native.screenStop(); }
  };
  async function stop() {
    if (!active.current) return;
    const duration = acc.current + (paused.current ? 0 : Date.now() - started.current);
    setState('saving'); setMenu(false);
    const bytes = await native.micStop(true);
    cleanup();
    const sc = screenRef.current; screenRef.current = null; setScreen(null);
    if (!bytes || !bytes.byteLength) { ui.toast('A gravação veio vazia.'); setState('idle'); setTarget(null); if (sc) await finishScreen(sc); return; }
    // A screen recording keeps its sound inside the video (Filmes › Talos, "Gravações de tela"): no audio note,
    // unless it was started from a note, which then gets the audio and a line pointing at the video.
    if (sc && !target?.noteId) { await finishScreen(sc); setState('idle'); setTarget(null); ui.go({ view: 'recordings' }); return; }
    const mime = 'audio/mp4';
    const blob = new Blob([bytes], { type: mime });
    const stamp = new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    let noteId = target?.noteId;
    if (!noteId) noteId = await createNote({ title: `Áudio ${stamp}`, kind: 'audio', folderId: target?.folderId ?? null });
    const attId = uuidv7();
    await mutate([upsert('attachments', attId, { owner_type: 'note', owner_id: noteId, kind: 'audio', filename: `audio-${Date.now()}.m4a`, mime, size: blob.size, sha256: null, duration_ms: duration, transcript: null, transcript_status: null, upload_status: 'pending' })]);
    await appendAudioBlock(noteId, attId, target?.blockId);
    if (sc) await finishScreen(sc, noteId);
    try { await uploadFile(attId, blob); ui.toast('Áudio salvo. Transcrevendo no Mac…'); }
    catch (e: any) { ui.toast(`Falha ao enviar o áudio: ${e.message}`); }
    setState('idle');
    if (!target?.noteId) { localStorage.setItem('talos.notes.kind', 'audio'); ui.go({ view: 'notes', id: noteId }); }
    setTarget(null);
  }

  cmds.current = {
    stop: () => { void stop(); }, pause, cancel,
    screen: (id: number) => {
      if (!active.current) { setTarget({}); void start({ screenId: id }); return; }
      void native.screens().then((l) => { const sc = l.find((x) => x.id === id); if (sc && screenRef.current?.id !== id) void toggleScreen(sc); });
    },
  };
  useEffect(() => () => clearInterval(timer.current), []);
  useEffect(() => { if (isTauri) native.keepMacMic(keepMacMic()); }, []);

  if (state === 'idle') return null;
  const pref = localStorage.getItem(MIC_KEY) ?? '';
  return (
    <div className="toast" style={{ bottom: 22, padding: '10px 14px', gap: 12, background: 'var(--card-elevated)', color: 'var(--text)', border: '1px solid var(--border)' }}>
      {state === 'saving' ? <span>Salvando…</span> : <>
        <span className="rec-dot" style={state === 'paused' ? { animation: 'none', opacity: .4 } : undefined} />
        <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, width: 42 }}>{fmtDur(ms)}</span>
        <div className="wave">{levels.map((h, i) => <i key={i} style={{ height: h }} />)}</div>
        <div style={{ position: 'relative' }}>
          <button className={`btn sm ${screen ? 'primary' : ''}`} onClick={openMenu} title="Gravar a tela também / microfone">
            <Monitor />{screen ? screen.name : 'Tela'}<ChevronDown />
          </button>
          {menu && (
            <div className="rec-menu">
              <div className="menu-h">Gravar a tela junto</div>
              {screens.map((sc) => (
                <button key={sc.id} className="menu-item" onClick={() => toggleScreen(sc)}>
                  <Monitor />{sc.name}{sc.main ? ' (principal)' : ''}{screen?.id === sc.id && <Check style={{ marginLeft: 'auto' }} />}
                </button>
              ))}
              {!screens.length && <div className="menu-item faint">Procurando monitores…</div>}
              {screen && <button className="menu-item" onClick={() => toggleScreen(null)}><X />Parar a gravação da tela</button>}
              <div className="menu-sep" />
              <button className="menu-item" onClick={() => { localStorage.setItem(SYS_KEY, withSystem() ? '0' : '1'); setMenu(false); ui.toast(withSystem() ? 'Som do computador ligado (vale na próxima gravação).' : 'Som do computador desligado (vale na próxima gravação).'); }}>
                <Volume2 />Gravar o som do computador{withSystem() && <Check style={{ marginLeft: 'auto' }} />}
              </button>
              <button className="menu-item" onClick={() => { const v = !keepMacMic(); localStorage.setItem(KEEP_KEY, v ? '1' : '0'); native.keepMacMic(v); setMenu(false); ui.toast(v ? 'O microfone do Mac fica como entrada padrão, mesmo com fone Bluetooth.' : 'O macOS volta a escolher a entrada sozinho.'); }}>
                <Mic />Manter o microfone do Mac como padrão{keepMacMic() && <Check style={{ marginLeft: 'auto' }} />}
              </button>
              <div className="menu-sep" />
              <div className="menu-h">Microfone</div>
              <button className="menu-item" onClick={() => switchMic('')}><Mic />Automático (microfone do Mac){!pref && <Check style={{ marginLeft: 'auto' }} />}</button>
              {mics.map((m) => (
                <button key={m.id} className="menu-item" onClick={() => switchMic(m.id)}>
                  <Mic />{m.name}{m.bluetooth ? ' · Bluetooth' : ''}{micId === m.id && <span className="faint" style={{ marginLeft: 'auto', fontSize: 11 }}>em uso</span>}{pref === m.id && <Check style={{ marginLeft: micId === m.id ? 4 : 'auto' }} />}
                </button>
              ))}
              {mics.some((m) => m.bluetooth) && <div className="faint" style={{ fontSize: 11, padding: '4px 9px 2px', maxWidth: 260 }}>Microfone de fone Bluetooth deixa o fone em modo ligação: som abafado e baixo.</div>}
            </div>
          )}
        </div>
        <button className="icon-btn" onClick={pause} title={state === 'paused' ? 'Continuar' : 'Pausar'}>{state === 'paused' ? <Play /> : <Pause />}</button>
        <button className="btn sm primary" onClick={stop}><Square />Salvar</button>
        <button className="icon-btn" onClick={cancel} title="Descartar"><X /></button>
      </>}
    </div>
  );
}

/** Dictation into a text field (WebKit speech recognition when available). */
export function dictation(onText: (t: string) => void) {
  const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  if (!SR) { ui.toast('Ditado não disponível aqui. Use Fn Fn (ditado do macOS) ou grave um áudio.'); return; }
  const r = new SR(); r.lang = 'pt-BR'; r.interimResults = false;
  r.onresult = (e: any) => onText(e.results[0][0].transcript);
  r.onerror = () => ui.toast('Não consegui ouvir. Tente de novo.');
  r.start(); ui.toast('Ouvindo…');
}
export { Mic };
