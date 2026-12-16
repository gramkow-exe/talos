// Gravações de tela: every video in ~/Movies/Talos (made from the recorder or the island), newest first.
// Each one also has an audio note with the transcript; the note is found by the file name in its callout.
import { useEffect, useState } from 'react';
import { MonitorPlay, Play, FolderOpen, Trash2, FileText, Circle } from 'lucide-react';
import { PageHead } from '../components/ui.tsx';
import { native } from '../lib/native.ts';
import { ui } from '../lib/ui-state.ts';
import { rows, useData } from '../lib/store.ts';
import type { Block } from '../lib/data.ts';

type Rec = { path: string; name: string; created: number; size: number; duration: number };

const fmtDur = (s: number) => { const m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? `${h}h${String(m % 60).padStart(2, '0')}` : `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const fmtSize = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

export function RecordingsView() {
  const [list, setList] = useState<Rec[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const load = () => native.screenRecordings().then(setList);
  useEffect(() => {
    load();
    // a recording that just finished shows up without leaving the page
    const off = native.listen<{ state: string }>('recorder:state', (s) => { if (s.state === 'idle') setTimeout(load, 1500); });
    return () => { off.then((f) => f()); };
  }, []);
  useEffect(() => {
    list?.forEach((r) => { if (!(r.path in thumbs)) native.screenThumb(r.path).then((t) => setThumbs((m) => ({ ...m, [r.path]: t ?? '' }))); });
  }, [list]);

  // note that mentions the video's file name (the recorder adds a callout with it)
  const noteOf = useData(() => {
    const m: Record<string, string> = {};
    for (const b of rows<Block>('blocks')) {
      if (b.type !== 'callout') continue;
      const hit = /Gravação de tela \(.*\): (.+\.mov)/.exec(b.content ?? '');
      if (hit) m[hit[1]] = b.note_id;
    }
    return m;
  }, []);

  async function trash(r: Rec) {
    if (!(await native.confirm(`Mover “${r.name}” para o Lixo?`, 'Mover para o Lixo'))) return;
    if (await native.screenTrash(r.path)) { setList((l) => l?.filter((x) => x.path !== r.path) ?? null); ui.toast('Movida para o Lixo.'); }
  }

  return (
    <>
      <PageHead title="Gravações de tela" sub="Tela com o som do computador e do microfone. Comece pela ilha (Gravar tela) ou pelo botão Tela na barra de gravação.">
        <button className="btn sm" onClick={() => native.screenReveal('')}><FolderOpen />Abrir pasta</button>
        <button className="btn sm primary" onClick={() => window.dispatchEvent(new CustomEvent('record:start', { detail: { askScreen: true } }))}><Circle />Gravar tela</button>
      </PageHead>
      <div className="page">
        {list && !list.length && (
          <div className="empty" style={{ padding: '60px 0', textAlign: 'center' }}>
            <MonitorPlay size={34} style={{ opacity: .4 }} />
            <div style={{ marginTop: 10, fontWeight: 600 }}>Nenhuma gravação de tela ainda</div>
            <div className="faint" style={{ fontSize: 13, marginTop: 4 }}>Passe o mouse no notch e toque em Gravar tela.</div>
          </div>
        )}
        <div className="rec-grid">
          {list?.map((r) => {
            const file = r.path.split('/').pop()!;
            const note = noteOf[file];
            return (
              <div key={r.path} className="rec-card">
                <button className="rec-thumb" onClick={() => native.quickLook(r.path)} title="Assistir">
                  {thumbs[r.path] ? <img src={thumbs[r.path]} /> : <MonitorPlay size={28} />}
                  <span className="rec-play"><Play size={18} /></span>
                  {r.duration > 0 && <span className="rec-dur">{fmtDur(r.duration)}</span>}
                </button>
                <div className="row" style={{ gap: 6, padding: '8px 2px 0' }}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>{new Date(r.created).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
                    <div className="faint" style={{ fontSize: 12 }}>{fmtSize(r.size)}</div>
                  </div>
                  {note && <button className="icon-btn" title="Abrir a nota (transcrição)" onClick={() => ui.go({ view: 'notes', id: note })}><FileText /></button>}
                  <button className="icon-btn" title="Mostrar no Finder" onClick={() => native.screenReveal(r.path)}><FolderOpen /></button>
                  <button className="icon-btn" title="Mover para o Lixo" onClick={() => trash(r)}><Trash2 /></button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
