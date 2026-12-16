// Quick Launcher (⌥Space): a floating NSPanel over any app. Type to search everything or to
// create in natural language ("reunião amanhã 10h com fornecedor", "Ligar contador sexta #fiscal").
// The destination row picks the list for new tasks and the folder for new notes/drawings (Tab / ⇧Tab cycle them);
// both, and the last "Criar" action used, are remembered between openings.
// "yt <música>" (or "tocar …") plays it on YouTube Music; "c <pergunta>" asks Claude in an incognito chat;
// "ask <pergunta>" offers the incognito chat first and, below it, a new chat inside Talos.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, CheckCircle2, FileText, Calendar, Mic, Bot, Plus, Sun, Inbox, Hash, ArrowRight, Video, PenTool, CalendarDays, Folder as FolderIcon, ListTodo, ChevronDown, Check, Music, Sparkles, AudioLines, ListPlus, ListMusic, MessageSquare } from 'lucide-react';
import { dayLabel } from '@talos/ui';
import { rruleLabel } from '@talos/core';
import { useData } from '../lib/store.ts';
import { lists, folders, notes, openTasks, parseQuickAdd, quickAdd, createNote, eventsBetween, tags, listIcon, type Task } from '../lib/data.ts';
import { get, post } from '../lib/api.ts';
import { native } from '../lib/native.ts';

interface Item { key: string; group: string; icon: any; label: React.ReactNode; hint?: string; run: () => void | Promise<void> }

const K = { list: 'talos.launcher.list', folder: 'talos.launcher.folder', last: 'talos.launcher.lastCreate' };
const load = (k: string) => localStorage.getItem(k) || null;
const save = (k: string, v: string | null) => (v ? localStorage.setItem(k, v) : localStorage.removeItem(k));

export function Launcher() {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [fts, setFts] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const [listId, setListIdState] = useState<string | null>(() => load(K.list));
  const [folderId, setFolderIdState] = useState<string | null>(() => load(K.folder));
  const setListId = (v: string | null) => { setListIdState(v); save(K.list, v); };
  const setFolderId = (v: string | null) => { setFolderIdState(v); save(K.folder, v); };
  const allLists = useData(() => lists().filter((l) => l.system_key !== 'inbox'), []); // "none" = Inbox
  const allFolders = useData(() => folders(), []);
  // Forget a remembered list/folder that was deleted meanwhile.
  const list = allLists.find((l) => l.id === listId) ?? null;
  const folder = allFolders.find((f) => f.id === folderId) ?? null;
  const cycle = <T extends { id: string }>(xs: T[], cur: string | null, set: (v: string | null) => void, withNone: boolean) => {
    const ids: (string | null)[] = [...(withNone ? [null] : []), ...xs.map((x) => x.id)];
    set(ids[(ids.indexOf(cur) + 1) % ids.length] ?? null);
  };
  const remember = (key: string) => localStorage.setItem(K.last, key);
  useEffect(() => {
    const focus = () => { setQ(''); setSel(0); setListIdState(load(K.list)); setFolderIdState(load(K.folder)); setTimeout(() => input.current?.focus(), 30); get('/flows').then(setAgents).catch(() => {}); };
    focus();
    const off = native.listen('launcher:open', focus);
    return () => { off.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setFts([]); return; }
    const t = setTimeout(() => get<any[]>(`/v2/search?q=${encodeURIComponent(q)}&limit=8`).then(setFts).catch(() => {}), 120);
    return () => clearTimeout(t);
  }, [q]);
  const close = () => { setQ(''); native.hideWindow(); };
  const open = (route: string) => { native.openMain(route); close(); };
  const p = useMemo(() => (q.trim() ? parseQuickAdd(q) : null), [q]);

  const items: Item[] = useData(() => {
    const out: Item[] = [];
    const ql = q.trim().toLowerCase();
    // Music: a "yt"/"tocar" prefix puts it first; otherwise it's offered at the end of the results.
    const song = q.trim().match(/^(yt|ytm|tocar|toca|play)\s+(.+)$/i)?.[2]?.trim();
    const playItem = (term: string): Item => ({ key: 'yt-play', group: 'Música', icon: Music, label: <>Tocar no YouTube Music: <b>{term}</b></>, hint: 'Busca e toca o primeiro resultado',
      run: () => { native.musicCommand(`play:${term}`); close(); } });
    const askSong: Item = { key: 'yt-ask', group: 'Música', icon: Music, label: <>Tocar no YouTube Music <span className="faint">— digite o nome da música</span></>, hint: 'yt …',
      run: () => { setQ('yt '); setSel(0); input.current?.focus(); } };
    // Playlists by nickname: "yt uruguai" plays it, "yt uruguai add" saves the song playing now into it.
    const pl = song?.match(/^(.+?)(?:\s+(add|adicionar|salvar|\+))?$/i);
    const plName = pl ? ytPlaylists()[pl[1].toLowerCase()] : undefined;
    if (plName && pl?.[2]) out.push({ key: 'yt-pl-add', group: 'Música', icon: ListPlus, label: <>Adicionar a música atual a <b>{plName}</b></>, hint: 'YouTube Music',
      run: () => { native.musicCommand(`ytpl:add:${plName}`); close(); } });
    else if (plName) out.push({ key: 'yt-pl-play', group: 'Música', icon: ListMusic, label: <>Tocar a playlist <b>{plName}</b></>, hint: `yt ${pl![1]} add para adicionar`,
      run: () => { native.musicCommand(`ytpl:play:${plName}`); close(); } });
    if (song) out.push(playItem(song));
    else if (/^(yt|ytm|tocar|toca|play)$/i.test(q.trim())) return [askSong];
    // Claude (claude.ai, incognito chat): "c <pergunta>" sends it; "claude"/"voz" alone offer text and voice.
    const ask = q.trim().match(/^(c|cl|claude|ask|\?)\s+(.+)$/i)?.[2]?.trim();
    const isAsk = /^ask(\s|$)/i.test(q.trim());
    const claudeText = (term = ''): Item => ({ key: 'cl-text', group: 'Claude', icon: Sparkles,
      label: term ? <>Perguntar ao Claude: <b>{term}</b></> : 'Claude — chat anônimo por texto', hint: term ? 'chat anônimo' : 'c …',
      run: () => { native.claudeWeb(term ? 'text' : 'new', term); close(); } });
    const claudeVoice: Item = { key: 'cl-voice', group: 'Claude', icon: AudioLines, label: 'Claude — chat anônimo por voz', hint: 'voz',
      run: () => { native.claudeWeb('voice'); close(); } };
    const talosChat = (term = ''): Item => ({ key: 'cl-talos', group: 'Claude', icon: MessageSquare,
      label: term ? <>Perguntar no chat do Talos: <b>{term}</b></> : 'Chat interno do Talos', hint: 'chat interno',
      run: () => open(term ? `chat:${term}` : 'chat') });
    if (isAsk) return ask ? [claudeText(ask), talosChat(ask)] : [claudeText(), talosChat()];
    if (ask && !/^(voz|voice)$/i.test(ask)) out.push(claudeText(ask));
    else if (/^(c|cl|claude|claude voz|c voz|voz|voice)$/i.test(q.trim())) return /voz|voice/i.test(q) ? [claudeVoice, claudeText()] : [claudeText(), claudeVoice];
    if (p) {
      const meta = [p.due && `${dayLabel(p.due)}${p.time ? ` ${p.time}` : ''}`, p.rrule && rruleLabel(p.rrule), p.tags.map((t) => `#${t}`).join(' '), p.priority ? '!'.repeat(p.priority) : ''].filter(Boolean).join(' · ');
      const target = p.listName ? `@${p.listName}` : list ? list.name : 'Inbox';
      const where = folder ? folder.name : 'Sem pasta';
      const create: Item[] = [
        { key: 'new-task', group: 'Criar', icon: CheckCircle2, label: <>Nova tarefa: <b>{p.title}</b></>, hint: [meta, target].filter(Boolean).join(' · '), run: async () => { remember('new-task'); await quickAdd(q, { listId: list?.id ?? null }); close(); } },
        ...(p.due && p.time ? [{ key: 'new-event', group: 'Criar', icon: Video, label: <>Novo evento: <b>{p.title}</b></>, hint: `${dayLabel(p.due)} ${p.time}`, run: async () => { remember('new-event'); await quickAdd(/^(reuni|call|meet|evento)/i.test(q) ? q : `evento ${q}`); close(); } }] : []),
        { key: 'new-note', group: 'Criar', icon: FileText, label: <>Nova nota: <b>{q.trim()}</b></>, hint: where, run: async () => { remember('new-note'); const id = await createNote({ title: q.trim(), folderId: folder?.id ?? null }); open(`note:${id}`); } },
        { key: 'new-drawing', group: 'Criar', icon: PenTool, label: <>Novo desenho: <b>{q.trim()}</b></>, hint: where, run: async () => { remember('new-drawing'); const id = await createNote({ title: q.trim(), kind: 'drawing', folderId: folder?.id ?? null }); open(`note:${id}`); } },
        { key: 'ask', group: 'Criar', icon: Bot, label: <>Perguntar ao assistente</>, hint: 'Painel de IA', run: () => { remember('ask'); open(`ai:${q}`); } },
      ];
      // The action used last comes first, so Enter repeats it.
      const last = load(K.last); const i = create.findIndex((c) => c.key === last);
      if (i > 0) create.unshift(...create.splice(i, 1));
      out.push(...create);
    }
    if (!ql) {
      out.push({ key: 'go-today', group: 'Ir para', icon: Sun, label: 'Hoje', run: () => open('today') });
      out.push({ key: 'go-inbox', group: 'Ir para', icon: Inbox, label: 'Inbox', run: () => open('inbox') });
      out.push({ key: 'go-cal', group: 'Ir para', icon: Calendar, label: 'Calendário', run: () => open('calendar') });
      out.push({ key: 'go-notes', group: 'Ir para', icon: FileText, label: folder ? `Notas · ${folder.name}` : 'Notas', run: () => open(folder ? `folder:${folder.id}` : 'notes') });
      if (list) out.push({ key: 'go-list', group: 'Ir para', icon: ListTodo, label: `${listIcon(list)} ${list.name}`, run: () => open(`list:${list.id}`) });
      out.push({ key: 'rec', group: 'Ações', icon: Mic, label: 'Gravar áudio', hint: folder?.name, run: () => open(folder ? `record:${folder.id}` : 'record') });
      out.push({ key: 'daily', group: 'Ações', icon: CalendarDays, label: 'Nota do dia', run: async () => { const d = await get<any>('/v2/notes/daily'); open(`note:${d.id}`); } });
      out.push({ ...askSong, group: 'Ações', label: 'Tocar no YouTube Music' });
      out.push({ ...claudeText(), group: 'Ações' }, { ...claudeVoice, group: 'Ações' });
      out.push({ key: 'draw', group: 'Ações', icon: PenTool, label: 'Novo desenho', hint: folder?.name, run: async () => { const id = await createNote({ title: 'Desenho', kind: 'drawing', folderId: folder?.id ?? null }); open(`note:${id}`); } });
      const now = new Date(); const evs = eventsBetween(now, new Date(now.getTime() + 8 * 3600000)).slice(0, 3);
      for (const e of evs) out.push({ key: `ev-${e.id}${e.occ}`, group: 'Agenda', icon: e.meeting_url ? Video : Calendar, label: e.title, hint: new Date(e.start_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + (e.meeting_url ? ' · Entrar' : ''), run: () => { if (e.meeting_url) { native.openUrl(e.meeting_url); close(); } else open('calendar'); } });
      return out;
    }
    const tasks = openTasks().filter((t: Task) => t.title.toLowerCase().includes(ql)).slice(0, 6);
    for (const t of tasks) out.push({ key: `t-${t.id}`, group: 'Tarefas', icon: CheckCircle2, label: t.title, hint: t.due_date ? dayLabel(t.due_date) : undefined, run: () => open(`task:${t.id}`) });
    const ns = notes().filter((n) => n.title.toLowerCase().includes(ql)).slice(0, 5);
    const seen = new Set(ns.map((n) => n.id));
    for (const n of ns) out.push({ key: `n-${n.id}`, group: 'Notas', icon: FileText, label: `${n.icon ?? ''} ${n.title || 'Sem título'}`, run: () => open(`note:${n.id}`) });
    for (const h of fts) if (h.entity_type === 'note' && !seen.has(h.entity_id)) out.push({ key: `f-${h.entity_id}`, group: 'Notas', icon: FileText, label: h.title || 'Nota', hint: String(h.snippet ?? '').replace(/[«»]/g, '').slice(0, 60), run: () => open(`note:${h.entity_id}`) });
    for (const l of lists().filter((l) => l.name.toLowerCase().includes(ql)).slice(0, 3)) out.push({ key: `l-${l.id}`, group: 'Listas', icon: ArrowRight, label: `${listIcon(l)} ${l.name}`, run: () => open(`list:${l.id}`) });
    for (const t of tags().filter((t) => t.name.toLowerCase().includes(ql.replace('#', ''))).slice(0, 3)) out.push({ key: `tg-${t.id}`, group: 'Tags', icon: Hash, label: t.name, run: () => open(`tag:${t.id}`) });
    for (const a of agents.filter((a) => a.name.toLowerCase().includes(ql)).slice(0, 4)) out.push({ key: `a-${a.id}`, group: 'Executar', icon: Bot, label: `Executar ${a.name}`, run: async () => { await post(`/flows/${a.id}/run`, {}); close(); } });
    if (!song && !ask && ql.length >= 3) out.push({ ...claudeText(q.trim()), key: 'cl-any' }, playItem(q.trim()));
    return out;
  }, [q, fts, agents, p, listId, folderId]);

  useEffect(() => { if (sel >= items.length) setSel(0); }, [items.length]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') { e.preventDefault(); if (e.shiftKey) cycle(allFolders, folder?.id ?? null, setFolderId, true); else cycle(allLists, list?.id ?? null, setListId, true); native.haptic(1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); native.haptic(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); native.haptic(1); }
    else if (e.key === 'Enter') { e.preventDefault(); items[sel]?.run(); }
  };
  let lastGroup = '';
  return (
    <div className="launcher" onMouseDown={(e) => { if ((e.target as HTMLElement).classList.contains('launcher')) native.startDragging(); }}>
      <div className="q"><Search size={20} /><input ref={input} value={q} placeholder="Buscar ou criar… (ex.: Reunião amanhã 10h)" onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} autoFocus />
        {p?.due && <span className="pill">{dayLabel(p.due)}{p.time ? ` ${p.time}` : ''}</span>}</div>
      <div className="dest">
        <Picker icon={ListTodo} title="Lista das novas tarefas (Tab)" value={list?.id ?? null} onChange={(v) => { setListId(v); input.current?.focus(); }}
          options={[{ id: null, label: 'Inbox' }, ...allLists.map((l) => ({ id: l.id, label: `${listIcon(l)} ${l.name}` }))]} />
        <Picker icon={FolderIcon} title="Pasta das novas notas e desenhos (⇧Tab)" value={folder?.id ?? null} onChange={(v) => { setFolderId(v); input.current?.focus(); }}
          options={[{ id: null, label: 'Sem pasta' }, ...allFolders.map((f) => ({ id: f.id, label: f.name }))]} />
      </div>
      <div className="results">
        {items.map((it, i) => {
          const header = it.group !== lastGroup ? <div className="grp">{it.group}</div> : null; lastGroup = it.group;
          return <div key={it.key}>{header}<div className={`res ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => it.run()}><it.icon /><span className="ellipsis">{it.label}</span>{it.hint && <span className="k">{it.hint}</span>}</div></div>;
        })}
      </div>
      <div className="foot"><span><kbd>↵</kbd> abrir</span><span><kbd>↑↓</kbd> navegar</span><span><kbd>tab</kbd> lista</span><span><kbd>⇧tab</kbd> pasta</span><span><kbd>esc</kbd> fechar</span><span style={{ marginLeft: 'auto' }}>#tag · !prioridade · @lista · todo dia</span></div>
    </div>
  );
}
/** Nicknames of YouTube Music playlists for ⌥Espaço ("yt uruguai"); saved in talos.yt.playlists. */
function ytPlaylists(): Record<string, string> {
  try { return { uruguai: 'Uruguai Moles 2026', ...JSON.parse(localStorage.getItem('talos.yt.playlists') || '{}') }; } catch { return { uruguai: 'Uruguai Moles 2026' }; }
}
/** Pill that opens a small menu (instead of the native <select>): the whole pill is clickable. */
function Picker({ icon: Icon, title, value, options, onChange }: { icon: any; title: string; value: string | null; options: { id: string | null; label: string }[]; onChange: (v: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  const cur = options.find((o) => o.id === value) ?? options[0];
  return (
    <div className="picker" ref={box}>
      <button type="button" className={`pick ${open ? 'on' : ''}`} title={title} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        <Icon size={13} /><span className="ellipsis">{cur?.label}</span><ChevronDown size={12} className="chev" />
      </button>
      {open && (
        <div className="pick-menu">
          {options.map((o) => (
            <div key={o.id ?? '_'} className={`pick-opt ${o.id === value ? 'sel' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(o.id); setOpen(false); }}>
              <span className="ellipsis">{o.label}</span>{o.id === value && <Check size={13} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
void Plus; void Inbox;
