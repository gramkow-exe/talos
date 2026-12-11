// Audio capture on the Mac (MediaRecorder). The file is uploaded to the daemon like a phone
// upload; the Mac transcribes it with whisper.cpp and the transcript syncs back to the note.
import { useEffect, useRef, useState } from 'react';
import { Mic, Square, X, Pause, Play } from 'lucide-react';
import { upsert, uuidv7 } from '@talos/core';
import { mutate } from '../lib/store.ts';
import { createNote, inbox } from '../lib/data.ts';
import { uploadFile } from '../lib/api.ts';
import { appendAudioBlock, fmtDur } from './BlockEditor.tsx';
import { ui } from '../lib/ui-state.ts';
import { native } from '../lib/native.ts';

export function Recorder() {
  const [target, setTarget] = useState<{ noteId?: string; blockId?: string; folderId?: string | null } | null>(null);
  const [state, setState] = useState<'idle' | 'recording' | 'paused' | 'saving'>('idle');
  const [ms, setMs] = useState(0);
  const [levels, setLevels] = useState<number[]>(Array(28).fill(2));
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const acc = useRef(0);
  const raf = useRef(0);
  const stream = useRef<MediaStream | null>(null);
  const starting = useRef(false);

  useEffect(() => {
    // Only the window event: the "record" route from the launcher/tray already becomes `record:start` in App.
    // Listening to the native "navigate" event here too started two MediaRecorders at once, both writing into the
    // same file (doubled/garbled audio), and the first one was never stopped (mic left on).
    const h = (e: Event) => { const d = (e as CustomEvent).detail ?? {}; if (rec.current || starting.current) return; setTarget(d); start(); };
    window.addEventListener('record:start', h);
    return () => window.removeEventListener('record:start', h);
  }, []);

  async function start() {
    if (rec.current || starting.current) return;
    starting.current = true;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const r = new MediaRecorder(s, mime ? { mimeType: mime, audioBitsPerSecond: 64000 } : undefined);
      chunks.current = []; acc.current = 0; started.current = Date.now();
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      // No timeslice: WebKit then writes one regular MP4 at stop. With a timeslice it emits a fragmented MP4 whose
      // players (and afconvert) only see the first ~1 s fragment.
      r.start();
      rec.current = r; setState('recording'); ui.setRecording(true); native.haptic(0);
      const ctx = new AudioContext(); const src = ctx.createMediaStreamSource(s); const an = ctx.createAnalyser(); an.fftSize = 64; src.connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const tick = () => {
        an.getByteFrequencyData(buf);
        const avg = buf.reduce((a, b) => a + b, 0) / buf.length;
        setLevels((l) => [...l.slice(1), Math.max(2, Math.min(30, avg / 4))]);
        setMs(acc.current + (rec.current?.state === 'recording' ? Date.now() - started.current : 0));
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (e: any) {
      stream.current?.getTracks().forEach((t) => t.stop());
      ui.toast('Sem acesso ao microfone. Permita em Ajustes do Sistema › Privacidade › Microfone.');
      setTarget(null);
    } finally { starting.current = false; }
  }
  const pause = () => { const r = rec.current; if (!r) return; if (r.state === 'recording') { r.pause(); acc.current += Date.now() - started.current; setState('paused'); } else { r.resume(); started.current = Date.now(); setState('recording'); } };
  const cleanup = () => { cancelAnimationFrame(raf.current); stream.current?.getTracks().forEach((t) => t.stop()); rec.current = null; ui.setRecording(false); setMs(0); setLevels(Array(28).fill(2)); };
  const cancel = () => { rec.current?.stop(); cleanup(); setState('idle'); setTarget(null); };
  async function stop() {
    const r = rec.current; if (!r) return;
    const duration = acc.current + (r.state === 'recording' ? Date.now() - started.current : 0);
    setState('saving');
    await new Promise<void>((res) => { r.onstop = () => res(); r.stop(); });
    const mime = r.mimeType || 'audio/mp4';
    const blob = new Blob(chunks.current, { type: mime });
    cleanup();
    const stamp = new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    let noteId = target?.noteId;
    if (!noteId) noteId = await createNote({ title: `Áudio ${stamp}`, kind: 'audio', folderId: target?.folderId ?? null });
    const attId = uuidv7();
    const ext = mime.includes('webm') ? 'webm' : 'm4a';
    await mutate([upsert('attachments', attId, { owner_type: 'note', owner_id: noteId, kind: 'audio', filename: `audio-${Date.now()}.${ext}`, mime, size: blob.size, sha256: null, duration_ms: duration, transcript: null, transcript_status: null, upload_status: 'pending' })]);
    await appendAudioBlock(noteId, attId, target?.blockId);
    try { await uploadFile(attId, blob); ui.toast('Áudio salvo. Transcrevendo no Mac…'); }
    catch (e: any) { ui.toast(`Falha ao enviar o áudio: ${e.message}`); }
    setState('idle');
    if (!target?.noteId) { localStorage.setItem('talos.notes.kind', 'audio'); ui.go({ view: 'notes', id: noteId }); };
    setTarget(null);
    void inbox;
  }

  if (state === 'idle') return null;
  return (
    <div className="toast" style={{ bottom: 22, padding: '10px 14px', gap: 12, background: 'var(--card-elevated)', color: 'var(--text)', border: '1px solid var(--border)' }}>
      {state === 'saving' ? <span>Salvando…</span> : <>
        <span className="rec-dot" style={state === 'paused' ? { animation: 'none', opacity: .4 } : undefined} />
        <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, width: 42 }}>{fmtDur(ms)}</span>
        <div className="wave">{levels.map((h, i) => <i key={i} style={{ height: h }} />)}</div>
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
