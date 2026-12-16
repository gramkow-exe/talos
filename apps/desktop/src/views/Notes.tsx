import { useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen, FileText, Plus, Search, Star, Pin, Trash2, Folder as FolderIcon, PenTool, Hash, AudioLines, CalendarDays, Mic, Share, MoreHorizontal } from 'lucide-react';
import { keyBetween, upsert, uuidv7 } from '@talos/core';
import { byId, mutate, useData, rows, ordCmp, hlcIso } from '../lib/store.ts';
import { createNote, deleteNote, folders, isFavorite, noteText, notes, tagsOf, toggleFavorite, updateNote, addTag, removeTag, type Note, type Folder, type Attachment } from '../lib/data.ts';
import { get } from '../lib/api.ts';
import { BlockEditor } from '../components/BlockEditor.tsx';
import { ask, Empty, Pill, Seg, useMenu, type MenuEntry } from '../components/ui.tsx';
import { ui } from '../lib/ui-state.ts';
import { native } from '../lib/native.ts';

/** The root "Diário" folder that holds the daily notes (daemon: brain.daily). */
const dailyFolderId = () => folders().find((f) => f.name === 'Diário' && !f.parent_id)?.id ?? null;

/** Notes opened lately, newest first (kept on this Mac only). */
const RECENT_KEY = 'talos.notes.recent';
export const recentIds = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
function touchRecent(id: string) {
  const ids = [id, ...recentIds().filter((x) => x !== id)].slice(0, 30);
  localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  window.dispatchEvent(new Event('talos:recent'));
}
/** Re-renders when the recent notes change (this window or another one). */
export function subscribeRecent(f: () => void) {
  const s = (e: StorageEvent) => { if (e.key === RECENT_KEY) f(); };
  window.addEventListener('talos:recent', f); window.addEventListener('storage', s);
  return () => { window.removeEventListener('talos:recent', f); window.removeEventListener('storage', s); };
}

/** Drag payload for notes: drop on a folder in the sidebar to move it there. */
export const NOTE_DRAG = 'text/talos-note';
export const dragNote = (id: string) => (e: React.DragEvent) => { e.dataTransfer.setData(NOTE_DRAG, id); e.dataTransfer.effectAllowed = 'move'; };
export function moveNoteTo(id: string, folderId: string | null) {
  const n = byId<Note>('notes', id);
  if (!n || (n.folder_id ?? null) === folderId) return;
  updateNote(id, { folder_id: folderId }); native.haptic(1);
  ui.toast(folderId ? `Movida para ${byId<Folder>('folders', folderId)?.name ?? 'a pasta'}` : 'Movida para fora das pastas');
}

/** Right-click menu of a note (notes list and sidebar). `reopen` shows a second menu at the same spot. */
export function noteMenu(n: Note, reopen: (items: (MenuEntry | 'sep')[]) => void): (MenuEntry | 'sep')[] {
  const what = n.kind === 'audio' ? 'áudio' : n.kind === 'drawing' ? 'desenho' : 'nota';
  return [
    { label: 'Abrir', icon: <FileText />, onClick: () => ui.go({ view: 'notes', id: n.id }) },
    { label: n.pinned ? 'Desafixar' : 'Fixar', icon: <Pin />, onClick: () => updateNote(n.id, { pinned: n.pinned ? 0 : 1 } as any) },
    { label: 'Mover para pasta…', icon: <FolderIcon />, onClick: () => setTimeout(() => reopen([
      ...(n.folder_id ? [{ label: 'Sem pasta', onClick: () => moveNoteTo(n.id, null) } as MenuEntry, 'sep' as const] : []),
      ...folders().filter((f) => f.id !== n.folder_id).map((f): MenuEntry => ({ label: folderPath(f), icon: <FolderIcon />, onClick: () => moveNoteTo(n.id, f.id) })),
    ]), 0) },
    'sep',
    { label: `Excluir ${what}`, icon: <Trash2 />, danger: true, onClick: async () => {
      if (!(await native.confirm(`Excluir ${what === 'nota' ? 'a nota' : `o ${what}`} "${n.title || 'Sem título'}"?`))) return;
      const open = ui.get().route.view === 'notes' && ui.get().route.id === n.id;
      deleteNote(n.id);
      if (open) ui.go({ view: 'notes', q: ui.get().route.q });
    } },
  ];
}


const rel = (iso: string) => { const d = new Date(iso); const diff = (Date.now() - d.getTime()) / 86400000; return diff < 1 ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : diff < 7 ? d.toLocaleDateString('pt-BR', { weekday: 'short' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }); };

export function NotesView({ id, folder }: { id?: string | null; folder?: string }) {
  const [q, setQ] = useState('');
  const [kind, setKindState] = useState<'notes' | 'audio'>(() => (localStorage.getItem('talos.notes.kind') as 'audio') || 'notes');
  const setKind = (k: 'notes' | 'audio') => { setKindState(k); localStorage.setItem('talos.notes.kind', k); };
  const [hits, setHits] = useState<Set<string> | null>(null);
  const [listHidden, setListHidden] = useState(() => localStorage.getItem('talos.notes.listHidden') === '1');
  const toggleList = () => { localStorage.setItem('talos.notes.listHidden', listHidden ? '0' : '1'); setListHidden(!listHidden); };
  useEffect(() => {
    if (!q.trim()) { setHits(null); return; }
    const t = setTimeout(() => get<any[]>(`/v2/search?q=${encodeURIComponent(q)}&limit=100`).then((r) => setHits(new Set(r.filter((x) => x.entity_type === 'note' || x.type === 'note').map((x) => x.entity_id ?? x.id)))).catch(() => setHits(null)), 180);
    return () => clearTimeout(t);
  }, [q]);
  const list = useData(() => {
    let ns = notes().filter((n) => (kind === 'audio') === (n.kind === 'audio'));
    const audioOf = (id: string) => rows<Attachment>('attachments').find((a) => a.owner_type === 'note' && a.owner_id === id && a.kind === 'audio');
    if (folder === 'recent') {
      // Opened lately first, then whatever was edited in the last week.
      const order = recentIds(); const week = new Date(Date.now() - 7 * 86400000).toISOString();
      const rank = (n: Note) => { const i = order.indexOf(n.id); return i < 0 ? order.length : i; };
      return ns.filter((n) => order.includes(n.id) || n.updated_at >= week).sort((a, b) => rank(a) - rank(b) || (a.updated_at < b.updated_at ? 1 : -1)).slice(0, 30)
        .filter((n) => !q.trim() || n.title.toLowerCase().includes(q.toLowerCase()) || hits?.has(n.id)).map(withPreview);
    }
    if (folder && folder !== 'all') ns = folder === 'pinned' ? ns.filter((n) => n.pinned) : ns.filter((n) => n.folder_id === folder);
    // Daily notes live only in their "Diário" folder; the general list (and search, which still finds them) stays clean.
    else if (!q.trim()) { const daily = dailyFolderId(); if (daily) ns = ns.filter((n) => n.folder_id !== daily); }
    if (q.trim()) { const ql = q.toLowerCase(); ns = ns.filter((n) => n.title.toLowerCase().includes(ql) || hits?.has(n.id) || (kind === 'audio' && audioOf(n.id)?.transcript?.toLowerCase().includes(ql))); }
    return ns.sort((a, b) => (b.pinned - a.pinned) || (a.updated_at < b.updated_at ? 1 : -1)).map(withPreview);
    function withPreview(n: Note) {
      if (n.kind !== 'audio') return { n, preview: noteText(n.id), dur: null as number | null };
      const a = audioOf(n.id);
      const preview = a?.transcript || (a?.transcript_status === 'running' ? 'Transcrevendo…' : a?.transcript_status === 'unavailable' ? 'Sem transcrição' : 'Aguardando transcrição');
      return { n, preview, dur: a?.duration_ms ?? null };
    }
  }, [folder, q, hits, kind]);
  const f = folder && folder !== 'all' && folder !== 'pinned' && folder !== 'recent' ? byId<Folder>('folders', folder) : null;
  const current = id ?? list[0]?.n.id ?? null;
  useEffect(() => { if (id) touchRecent(id); }, [id]);
  const menu = useMenu();
  const add = async () => { if (kind === 'audio') { window.dispatchEvent(new CustomEvent('record:start', { detail: { folderId: f?.id ?? null } })); return; } const nid = await createNote({ folderId: f?.id ?? null }); ui.go({ view: 'notes', id: nid, q: folder }); };

  return (
    <div className={`notes-layout ${listHidden ? 'list-hidden' : ''}`}>
      <div className="notes-list">
        <div className="row" style={{ padding: '14px 6px 10px' }}>
          <b className="grow" style={{ fontSize: 17, fontFamily: 'var(--font-display)' }}>{f ? f.name : folder === 'pinned' ? 'Fixadas' : folder === 'recent' ? 'Recentes' : kind === 'audio' ? 'Áudios' : 'Notas'}</b>
          <button className="icon-btn" title="Nota do dia" onClick={async () => { const d = await get('/v2/notes/daily'); ui.go({ view: 'notes', id: d.id ?? d.note?.id, q: d.folder_id ?? dailyFolderId() ?? undefined }); }}><CalendarDays /></button>
          <button className="icon-btn" title="Novo desenho" onClick={async () => { const nid = await createNote({ folderId: f?.id ?? null, kind: 'drawing', title: 'Desenho' }); ui.go({ view: 'notes', id: nid, q: folder }); }}><PenTool /></button>
          <button className="icon-btn" title={kind === 'audio' ? 'Gravar áudio' : 'Nova nota (⇧⌘N)'} onClick={add}>{kind === 'audio' ? <Mic /> : <Plus />}</button>
        </div>
        <div style={{ padding: '0 4px 8px' }}><Seg value={kind} options={[['notes', 'Notas'], ['audio', 'Áudios']]} onChange={setKind} /></div>
        <div className="row" style={{ padding: '0 4px 8px' }}>
          <div className="row grow" style={{ background: 'var(--surface)', borderRadius: 9, padding: '0 8px', height: 30 }}><Search size={14} className="faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={kind === 'audio' ? 'Buscar nos áudios' : 'Buscar nas notas'} style={{ border: 0, outline: 'none', background: 'transparent', flex: 1 }} /></div>
        </div>
        {list.map(({ n, preview, dur }) => (
          <div key={n.id} className={`note-item ${n.id === current ? 'active' : ''}`} onClick={() => ui.go({ view: 'notes', id: n.id, q: folder })}
            draggable onDragStart={dragNote(n.id)} onContextMenu={(e) => { const at = { clientX: e.clientX, clientY: e.clientY }; menu.open(e, noteMenu(n, (items) => menu.open(at, items))); }}>
            <div className="t ellipsis">{n.pinned ? '📌 ' : ''}{n.kind === 'audio' && <AudioLines size={13} style={{ verticalAlign: -2, marginRight: 5, color: 'var(--accent)' }} />}{n.icon ? `${n.icon} ` : n.kind === 'drawing' ? '✏️ ' : ''}{n.title || 'Sem título'}</div>
            {preview && <div className="p">{preview}</div>}
            <div className="d">{dur ? `${Math.floor(Math.round(dur / 1000) / 60)}:${String(Math.round(dur / 1000) % 60).padStart(2, '0')} · ` : ''}{rel(hlcIso(n.updated_at))}{n.folder_id && !f ? ` · ${byId<Folder>('folders', n.folder_id)?.name ?? ''}` : ''}</div>
          </div>
        ))}
        {menu.node}
        {!list.length && <Empty title={q ? 'Nada encontrado' : kind === 'audio' ? 'Nenhum áudio' : 'Nenhuma nota'} hint={!q && kind === 'audio' ? 'Clique no microfone para gravar.' : undefined} />}
      </div>
      <div style={{ overflowY: 'auto', minWidth: 0, position: 'relative' }}>
        <button className="icon-btn" title={listHidden ? 'Mostrar lista de notas' : 'Ocultar lista de notas'} onClick={toggleList} style={{ position: 'sticky', top: 10, left: 10, zIndex: 5, float: 'left', margin: '10px 0 0 10px' }}>{listHidden ? <PanelLeftOpen /> : <PanelLeftClose />}</button>
        {current ? <NoteEditor key={current} id={current} /> : <Empty icon={<FileText />} title="Selecione ou crie uma nota" />}
      </div>
    </div>
  );
}

const EMOJIS = ['📝', '📌', '💡', '📚', '🧠', '🎯', '📊', '🗂️', '🧾', '🏭', '💼', '✅', '🔒', '🌱', '🚀', '❤️'];

function NoteEditor({ id }: { id: string }) {
  const note = useData(() => byId<Note>('notes', id), [id]);
  const tags = useData(() => tagsOf('note', id), [id]);
  const fav = useData(() => isFavorite('note', id), [id]);
  const [tagIn, setTagIn] = useState('');
  const menu = useMenu();
  const [emoji, setEmoji] = useState(false);
  if (!note) return <Empty title="Nota não encontrada" />;
  const record = () => window.dispatchEvent(new CustomEvent('record:start', { detail: { noteId: id } }));
  const actions = (
    <>
        <button className="icon-btn" title="Gravar áudio nesta nota" onClick={record}><Mic /></button>
        <button className={`icon-btn`} title="Favorito" onClick={() => toggleFavorite('note', id)}><Star fill={fav ? 'var(--accent)' : 'none'} color={fav ? 'var(--accent)' : undefined} /></button>
        <button className="icon-btn" title="Compartilhar" onClick={() => native.share(`${note.title}\n\n${document.querySelector('.editor')?.textContent ?? ''}`)}><Share /></button>
        <button className="icon-btn" onClick={(e) => menu.open(e, [
          { label: note.pinned ? 'Desafixar' : 'Fixar no topo', icon: <Pin />, onClick: () => updateNote(id, { pinned: note.pinned ? 0 : 1 }) },
          { label: 'Arquivar', icon: <FolderIcon />, onClick: () => { updateNote(id, { archived: 1 }); ui.go({ view: 'notes' }); } },
          'sep',
          { label: 'Excluir nota', icon: <Trash2 />, danger: true, onClick: async () => { if (await native.confirm('Excluir esta nota?')) { deleteNote(id); ui.go({ view: 'notes' }); } } },
        ])}><MoreHorizontal /></button>
    </>
  );
  const folderSelect = (
    <select className="chip" value={note.folder_id ?? ''} onChange={(e) => updateNote(id, { folder_id: e.target.value || null })} style={{ appearance: 'none', paddingRight: 10 }}>
      <option value="">📁 Sem pasta</option>
      {folders().map((f) => <option key={f.id} value={f.id}>📁 {folderPath(f)}</option>)}
    </select>
  );
  // A drawing is all canvas: one slim header row, then Excalidraw edge to edge.
  if (note.kind === 'drawing') return (
    <div className="draw-editor">
      <div className="draw-head">
        <button className="draw-icon" onClick={() => setEmoji(!emoji)} title="Ícone">{note.icon ?? '✏️'}</button>
        <TitleInput note={note} />
        {folderSelect}
        <span className="faint" style={{ fontSize: 12, whiteSpace: 'nowrap', margin: '0 6px' }}>Editado {rel(hlcIso(note.updated_at))}</span>
        <div className="row" style={{ gap: 2 }}>{actions}</div>
        {emoji && <div className="draw-emojis">{EMOJIS.map((e) => <button key={e} className="chip" style={{ fontSize: 17 }} onClick={() => { updateNote(id, { icon: e }); setEmoji(false); }}>{e}</button>)}<button className="chip" onClick={() => { updateNote(id, { icon: null }); setEmoji(false); }}>Remover</button></div>}
      </div>
      <Drawing key={note.id} note={note} />
      {menu.node}
    </div>
  );
  return (
    <div className="editor">
      <div className="row" style={{ position: 'absolute', right: 18, top: 14, gap: 2 }}>{actions}</div>
      <button className="note-icon" onClick={() => setEmoji(!emoji)}>{note.icon ?? (note.kind === 'drawing' ? '✏️' : <FileText size={36} color="var(--text-faint)" />)}</button>
      {emoji && <div className="row" style={{ flexWrap: 'wrap', gap: 2, marginBottom: 8 }}>{EMOJIS.map((e) => <button key={e} className="chip" style={{ fontSize: 17 }} onClick={() => { updateNote(id, { icon: e }); setEmoji(false); }}>{e}</button>)}<button className="chip" onClick={() => { updateNote(id, { icon: null }); setEmoji(false); }}>Remover</button></div>}
      <TitleInput note={note} />
      <div className="props">
        {folderSelect}
        {tags.map((t) => <span key={t.id} onClick={() => removeTag('note', id, t.id)} title="Remover tag"><Pill name={t.name} color={t.color} /></span>)}
        <span className="chip" style={{ padding: 0 }}><Hash size={12} style={{ marginLeft: 8 }} /><input value={tagIn} onChange={(e) => setTagIn(e.target.value)} placeholder="tag" style={{ border: 0, background: 'transparent', outline: 'none', width: 70, fontSize: 12 }}
          onKeyDown={(e) => { if (e.key === 'Enter' && tagIn.trim()) { addTag('note', id, tagIn.trim().replace(/^#/, '')); setTagIn(''); } }} /></span>
        <span className="faint" style={{ fontSize: 12, alignSelf: 'center', marginLeft: 'auto' }}>Editado {rel(hlcIso(note.updated_at))}</span>
      </div>
      <BlockEditor noteId={id} onRecord={(blockId) => window.dispatchEvent(new CustomEvent('record:start', { detail: { noteId: id, blockId } }))} />
      <Backlinks id={id} />
      {menu.node}
    </div>
  );
}

function TitleInput({ note }: { note: Note }) {
  const [v, setV] = useState(note.title);
  const t = useRef<any>(null);
  useEffect(() => { if (document.activeElement?.className !== 'note-title') setV(note.title); }, [note.title]);
  return <input className="note-title" value={v} placeholder="Sem título" onChange={(e) => { setV(e.target.value); clearTimeout(t.current); const val = e.target.value; t.current = setTimeout(() => updateNote(note.id, { title: val }), 300); }}
    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (document.querySelector('[data-block]') as HTMLElement | null)?.focus(); } }} />;
}

export function folderPath(f: Folder): string {
  const parts = [f.name]; let p = f.parent_id ? byId<Folder>('folders', f.parent_id) : undefined; let guard = 0;
  while (p && guard++ < 10) { parts.unshift(p.name); p = p.parent_id ? byId<Folder>('folders', p.parent_id) : undefined; }
  return parts.join(' / ');
}

function Backlinks({ id }: { id: string }) {
  const links = useData(() => rows('links').filter((l) => (l.to_type === 'note' && l.to_id === id) || (l.from_type === 'note' && l.from_id === id)).map((l) => {
    const other = l.to_id === id ? { t: l.from_type, i: l.from_id } : { t: l.to_type, i: l.to_id };
    return other.t === 'note' ? byId<Note>('notes', other.i) : undefined;
  }).filter((n): n is Note => !!n), [id]);
  if (!links.length) return null;
  return (
    <div style={{ marginTop: 40, borderTop: '1px solid var(--divider)', paddingTop: 14 }}>
      <div className="label" style={{ marginTop: 0 }}>Conexões · {links.length}</div>
      <div className="row" style={{ flexWrap: 'wrap' }}>{links.map((n) => <button key={n.id} className="chip" onClick={() => ui.go({ view: 'notes', id: n.id })}><FileText />{n.title || 'Sem título'}</button>)}</div>
    </div>
  );
}

/** Excalidraw (packages/draw-web) in an iframe; the scene is stored in notes.drawing. */
function Drawing({ note }: { note: Note }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const timer = useRef<any>(null);
  const dark = useMemo(() => matchMedia('(prefers-color-scheme: dark)').matches, []);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const m = e.data; if (!m?.talosDraw || e.source !== frame.current?.contentWindow) return;
      if (m.type === 'ready') frame.current?.contentWindow?.postMessage({ talosDraw: true, type: 'load', json: note.drawing ?? '', theme: dark ? 'dark' : 'light' }, '*');
      if (m.type === 'open' && /^https?:/.test(m.url)) native.openUrl(m.url);
      if (m.type === 'change') { clearTimeout(timer.current); timer.current = setTimeout(() => updateNote(note.id, { drawing: typeof m.scene === 'string' ? m.scene : JSON.stringify(m.scene) }), 600); }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [note.id]);
  return <iframe ref={frame} src="/draw/index.html" style={{ flex: 1, minHeight: 0, width: '100%', border: 0, display: 'block' }} />;
}

/** Folder helpers used by the sidebar. */
export async function newFolder(parentId: string | null = null) {
  const name = await ask(parentId ? 'Nova subpasta' : 'Nova pasta', '', 'Criar'); if (!name?.trim()) return;
  const id = uuidv7();
  const sib = folders().filter((f) => f.parent_id === parentId).sort(ordCmp);
  await mutate([upsert('folders', id, { parent_id: parentId, name: name.trim(), icon: null, color: null, ord: keyBetween(sib.at(-1)?.ord ?? null, null) })]);
  ui.go({ view: 'notes', q: id });
}
