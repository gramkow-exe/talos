import { useMemo, useState } from 'react';
import { ListChecks, Sun, CalendarRange, Inbox, Calendar, Flame, FileText, Hash, Plus, Search, Bot, Workflow, MessageSquare, LayoutDashboard, Settings, BookText, Wand2, History, CheckCircle2, Plug, Star, ChevronRight, Folder as FolderIcon, FolderOpen, AudioLines, PenTool, Pin, CheckSquare, Blocks, Files, MonitorPlay, Clock } from 'lucide-react';
import { useEffect } from 'react';
import { MODULES, useMod, type ModId } from '../lib/modules.ts';
import { ModIcon } from '../views/Extensions.tsx';
import { useData } from '../lib/store.ts';
import { byId } from '../lib/store.ts';
import { notes, dueOn, favorites, folders, listCount, lists, overdue, today, tags, inbox, deleteFolder, renameFolder, type Folder, type Note, type List } from '../lib/data.ts';
import { useFetch } from '../lib/automation.ts';
import { connection } from '../lib/api.ts';
import { ui, useUI, type Route, type View } from '../lib/ui-state.ts';
import { ask, useMenu } from './ui.tsx';
import { ListEditor } from '../views/Tasks.tsx';
import { newFolder, noteMenu, recentIds, subscribeRecent, dragNote, moveNoteTo, NOTE_DRAG } from '../views/Notes.tsx';
import { native } from '../lib/native.ts';
import { useSyncExternalStore } from 'react';
import { pillFor } from '@talos/ui';

function Item({ icon, node, label, route, count, hot, emoji, onContext, indent = 0, chevron, dragId, dropFolder }: { icon?: any; node?: React.ReactNode; label: string; route: Route; count?: number; hot?: boolean; emoji?: string | null; onContext?: (e: React.MouseEvent) => void; indent?: number;
  /** folders: the expand arrow */ chevron?: { open: boolean; toggle: () => void };
  /** notes: drag it onto a folder */ dragId?: string;
  /** folders (and "Todas as notas" = null): a note dropped here moves in */ dropFolder?: string | null }) {
  const cur = useUI((s) => s.route);
  const active = cur.view === route.view && (route.id === undefined || cur.id === route.id) && (route.q === undefined || cur.q === route.q);
  const [over, setOver] = useState(false);
  const Icon = icon;
  const takesNote = dropFolder !== undefined;
  return (
    <div className={`nav-item ${active ? 'active' : ''} ${over ? 'drop-over' : ''}`} style={indent ? { paddingLeft: 10 + indent * 14 } : undefined} onClick={() => ui.go(route)} onContextMenu={onContext}
      draggable={!!dragId} onDragStart={dragId ? dragNote(dragId) : undefined}
      onDragOver={(e) => { if (route.view === 'list' || route.view === 'inbox') e.preventDefault(); else if (takesNote && e.dataTransfer.types.includes(NOTE_DRAG)) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const nid = e.dataTransfer.getData(NOTE_DRAG);
        if (nid && takesNote) { e.preventDefault(); moveNoteTo(nid, dropFolder ?? null); chevron && !chevron.open && chevron.toggle(); return; }
        const tid = e.dataTransfer.getData('text/task'); const lid = route.view === 'inbox' ? inbox()?.id : route.id; if (tid && lid) { native.haptic(1); import('../lib/data.ts').then((m) => m.moveTask(tid, lid)); }
      }}>
      {chevron && <span className="nav-chev" onClick={(e) => { e.stopPropagation(); chevron.toggle(); }}><ChevronRight size={12} style={{ transform: chevron.open ? 'rotate(90deg)' : undefined, transition: 'transform .12s' }} /></span>}
      {node ? <span className="nav-ic">{node}</span> : emoji && !/^[a-z_]+$/.test(emoji) ? <span className="emoji">{emoji}</span> : Icon ? <Icon /> : <span className="emoji"><span className="dot" style={{ background: pillFor(label).fgDark, width: 8, height: 8 }} /></span>}
      <span className="ellipsis">{label}</span>
      {count ? <span className={`count ${hot ? 'hot' : ''}`}>{count}</span> : null}
    </div>
  );
}

function Section({ title, children, onAdd, id }: { title: string; children: React.ReactNode; onAdd?: () => void; id: string }) {
  const [open, setOpen] = useState(localStorage.getItem(`talos.sec.${id}`) !== '0');
  return (
    <>
      <div className="nav-section" onClick={() => { localStorage.setItem(`talos.sec.${id}`, open ? '0' : '1'); setOpen(!open); }}>
        <span className="row" style={{ gap: 4 }}><ChevronRight size={11} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform .12s' }} />{title}</span>
        {onAdd && <button onClick={(e) => { e.stopPropagation(); onAdd(); }}><Plus size={14} /></button>}
      </div>
      {open && children}
    </>
  );
}

type SpaceId = 'plan' | 'notes' | 'auto' | 'ext';
const SPACES: { id: SpaceId; label: string; icon: any }[] = [
  { id: 'plan', label: 'Tarefas', icon: CheckSquare },
  { id: 'notes', label: 'Notas', icon: FileText },
  { id: 'auto', label: 'Automação', icon: Bot },
  { id: 'ext', label: 'Extensões', icon: Blocks },
];
const AUTO_VIEWS: View[] = ['dashboard', 'chat', 'agents', 'agent', 'flows', 'flow', 'prompts', 'skills', 'runs', 'approvals', 'integrations'];
function spaceOf(view: View, _id?: string | null): SpaceId | null {
  if (view === 'notes' || view === 'recordings') return 'notes';
  if (AUTO_VIEWS.includes(view)) return 'auto';
  if (view === 'extensions' || view === 'ext') return 'ext';
  if (view === 'settings' || view === 'search') return null;
  return 'plan';
}

export function Sidebar() {
  const counts = useData(() => ({ today: dueOn(today()).length + overdue().length, late: overdue().length, inbox: inbox() ? listCount(inbox()!.id) : 0 }), []);
  const ls = useData(() => lists().filter((l) => l.system_key !== 'inbox').map((l) => ({ l, n: listCount(l.id) })), []);
  const fs = useData(() => folders(), []);
  const allNotes = useData(() => notes(), []);
  const recentTick = useSyncExternalStore(subscribeRecent, () => localStorage.getItem('talos.notes.recent') ?? '');
  const recent = useMemo(() => recentIds().map((id) => allNotes.find((n) => n.id === id)).filter((n): n is Note => !!n).slice(0, 8), [recentTick, allNotes]);
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('talos.side.openFolders') || '[]')));
  const toggleFolder = (id: string) => setOpenFolders((cur) => { const nx = new Set(cur); nx.has(id) ? nx.delete(id) : nx.add(id); localStorage.setItem('talos.side.openFolders', JSON.stringify([...nx])); return nx; });
  const noteIcon = (n: Note) => (n.kind === 'audio' ? AudioLines : n.kind === 'drawing' ? PenTool : FileText);
  const noteItem = (n: Note, depth: number, q?: string) => (
    <Item key={n.id} icon={noteIcon(n)} emoji={n.icon} label={n.title || 'Sem título'} route={{ view: 'notes', id: n.id, q }} indent={depth} dragId={n.id}
      onContext={(e) => { const at = { clientX: e.clientX, clientY: e.clientY }; menu.open(e, noteMenu(n, (items) => menu.open(at, items))); }} />
  );
  const tg = useData(() => tags(), []);
  const favs = useData(() => favorites().map((f) => ({ f, e: f.entity_type === 'note' ? byId<Note>('notes', f.entity_id) : f.entity_type === 'list' ? byId<List>('lists', f.entity_id) : undefined })).filter((x) => x.e), []);
  const { data: approvals } = useFetch<any[]>('/approvals?status=pending', ['approval.']);
  const { data: unseen } = useFetch<any[]>('/runs?unseen=1&limit=50', ['run.finished', 'runs.']);
  const online = useSyncExternalStore((f) => { connection.subs.add(f); return () => { connection.subs.delete(f); }; }, () => connection.online);
  const [newList, setNewList] = useState(false);
  const [editList, setEditList] = useState<List | null>(null);
  const menu = useMenu();
  const recording = useUI((s) => s.recording);
  const route = useUI((s) => s.route);
  const auto = useMod('automation');
  const island = useMod('island'), clack = useMod('clack'), music = useMod('music');
  const on: Record<ModId, boolean> = { automation: auto.enabled, island: island.enabled, clack: clack.enabled, music: music.enabled };
  const enabledExt = MODULES.filter((m) => on[m.id]);
  const disabledExt = MODULES.filter((m) => !on[m.id]);
  // The sidebar shows one "space" at a time; it follows the page you open, and the tabs switch it.
  const [space, setSpace] = useState<SpaceId>(() => (localStorage.getItem('talos.space') as SpaceId) || spaceOf(route.view));
  const pickSpace = (sp: SpaceId) => { setSpace(sp); localStorage.setItem('talos.space', sp); };
  useEffect(() => { const sp = spaceOf(route.view, route.id); if (sp) pickSpace(sp); }, [route.view, route.id]);
  useEffect(() => { if (space === 'auto' && !auto.enabled) pickSpace('plan'); }, [auto.enabled, space]);

  const folderTree = (parent: string | null, depth: number): React.ReactNode => fs.filter((f) => (f.parent_id ?? null) === parent).map((f: Folder) => (
    <div key={f.id}>
      <Item icon={openFolders.has(f.id) ? FolderOpen : FolderIcon} label={f.name} route={{ view: 'notes', q: f.id }} indent={depth} dropFolder={f.id}
        chevron={{ open: openFolders.has(f.id), toggle: () => toggleFolder(f.id) }}
        count={allNotes.filter((n) => n.folder_id === f.id).length || undefined}
        onContext={(e) => menu.open(e, [
          { label: 'Nova subpasta', onClick: () => newFolder(f.id) },
          { label: 'Renomear', onClick: async () => { const n = await ask('Renomear pasta', f.name, 'Salvar'); if (n?.trim()) renameFolder(f.id, n.trim()); } },
          { label: 'Excluir pasta', danger: true, onClick: async () => { if (await native.confirm(`Excluir a pasta "${f.name}"? As notas sobem um nível.`)) deleteFolder(f.id); } },
        ])} />
      {openFolders.has(f.id) && <>
        {folderTree(f.id, depth + 1)}
        {allNotes.filter((n) => n.folder_id === f.id).sort((a, b) => (b.pinned - a.pinned) || (a.updated_at < b.updated_at ? 1 : -1)).slice(0, 60).map((n) => noteItem(n, depth + 1, f.id))}
      </>}
    </div>
  ));

  return (
    <aside className="sidebar">
      <div className="side-top" />
      <div className="side-search" onClick={() => native.toggleLauncher().then(() => { if (!('__TAURI_INTERNALS__' in window)) ui.go({ view: 'search' }); })}><Search size={14} />Buscar ou criar<kbd>⌥ Espaço</kbd></div>
      <div className="spaces">
        {SPACES.filter((sp) => sp.id !== 'auto' || auto.enabled).map((sp) => {
          const Icon = sp.icon;
          const badge = sp.id === 'plan' ? counts.late > 0 : sp.id === 'auto' ? !!approvals?.some((a) => a.kind !== 'result') : false;
          return (
            <button key={sp.id} className={`space ${space === sp.id ? 'on' : ''}`} title={sp.label} onClick={() => pickSpace(sp.id)}>
              <Icon size={16} />{space === sp.id && <span>{sp.label}</span>}{badge && <i className="space-dot" />}
            </button>
          );
        })}
      </div>
      <div className="scroll">
        {space === 'plan' && <>
          <Item icon={Sun} label="Hoje" route={{ view: 'today' }} count={counts.today} hot={counts.late > 0} />
          <Item icon={CalendarRange} label="Próximos" route={{ view: 'upcoming' }} />
          <Item icon={Inbox} label="Inbox" route={{ view: 'inbox' }} count={counts.inbox} />
          <Item icon={Calendar} label="Calendário" route={{ view: 'calendar' }} />
          <Item icon={Flame} label="Hábitos" route={{ view: 'habits' }} />
          <Item icon={ListChecks} label="Resumo" route={{ view: 'overview' }} />

          {favs.filter(({ f }) => f.entity_type === 'list').length > 0 && <Section title="Favoritos" id="fav">
            {favs.filter(({ f }) => f.entity_type === 'list').map(({ f, e }) => <Item key={f.id} icon={Star} emoji={(e as any).icon} label={(e as any).name ?? 'Sem título'} route={{ view: 'list', id: f.entity_id }} />)}
          </Section>}

          <Section title="Listas" id="lists" onAdd={() => setNewList(true)}>
            {ls.map(({ l, n }) => <Item key={l.id} emoji={l.icon} label={l.name} route={{ view: 'list', id: l.id }} count={n}
              onContext={(e) => menu.open(e, [{ label: 'Editar lista', onClick: () => setEditList(l) }, { label: 'Favoritar', onClick: () => import('../lib/data.ts').then((m) => m.toggleFavorite('list', l.id)) }])} />)}
          </Section>

          {tg.length > 0 && <Section title="Tags" id="tags">
            {tg.map((t) => <Item key={t.id} icon={Hash} label={t.name} route={{ view: 'tag', id: t.id }} />)}
          </Section>}
        </>}

        {space === 'notes' && <>
          <Item icon={Files} label="Todas as notas" route={{ view: 'notes', q: 'all' }} dropFolder={null} />
          <Item icon={Pin} label="Fixadas" route={{ view: 'notes', q: 'pinned' }} />
          <Item icon={MonitorPlay} label="Gravações de tela" route={{ view: 'recordings' }} />
          {recent.length > 0 && <Section title="Recentes" id="recent">
            {recent.map((n) => noteItem(n, 0))}
            <Item icon={Clock} label="Ver todas as recentes" route={{ view: 'notes', q: 'recent' }} />
          </Section>}
          {favs.filter(({ f }) => f.entity_type === 'note').length > 0 && <Section title="Favoritos" id="favnotes">
            {favs.filter(({ f }) => f.entity_type === 'note').map(({ e }) => noteItem(e as Note, 0))}
          </Section>}
          <Section title="Pastas" id="folders" onAdd={() => newFolder(null)}>
            {folderTree(null, 0)}
          </Section>
        </>}

        {space === 'auto' && auto.enabled && <>
          <Item icon={LayoutDashboard} label="Painel" route={{ view: 'dashboard' }} />
          <Item icon={MessageSquare} label="Chat" route={{ view: 'chat' }} />
          <Item icon={Bot} label="Agentes" route={{ view: 'agents' }} />
          <Item icon={Workflow} label="Fluxos" route={{ view: 'flows' }} />
          <Item icon={BookText} label="Prompts" route={{ view: 'prompts' }} />
          <Item icon={Wand2} label="Skills" route={{ view: 'skills' }} />
          <Item icon={History} label="Execuções" route={{ view: 'runs' }} count={unseen?.length} />
          <Item icon={CheckCircle2} label="Aprovações" route={{ view: 'approvals' }} count={approvals?.filter((a) => a.kind !== 'result').length || undefined} hot={!!approvals?.some((a) => a.kind !== 'result')} />
          <Item icon={Plug} label="Integrações" route={{ view: 'integrations' }} />
        </>}

        {space === 'ext' && <>
          <Item icon={Blocks} label="Todas as extensões" route={{ view: 'extensions' }} />
          <Section title="Ligadas" id="ext-on">
            {enabledExt.length ? enabledExt.map((m) => <Item key={m.id} node={<ModIcon id={m.id} size={16} />} label={m.name} route={m.id === 'automation' ? { view: 'dashboard' } : { view: 'ext', id: m.id }} />)
              : <div className="nav-hint">Nenhuma extensão ligada ainda.</div>}
          </Section>
          {disabledExt.length > 0 && <Section title="Disponíveis" id="ext-off">
            {disabledExt.map((m) => <Item key={m.id} node={<ModIcon id={m.id} size={16} />} label={m.name} route={{ view: 'ext', id: m.id }} />)}
          </Section>}
        </>}
      </div>
      <div className="side-footer">
        <span className="dot" style={{ background: online ? 'var(--success)' : 'var(--danger)' }} />
        <span className="grow">{recording ? '● Gravando' : online ? 'Sincronizado' : 'Daemon offline'}</span>
        <button className="icon-btn" style={{ color: 'var(--chrome-muted)' }} title="Ajustes (⌘,)" onClick={() => ui.go({ view: 'settings' })}><Settings /></button>
      </div>
      {newList && <ListEditor onClose={() => setNewList(false)} />}
      {editList && <ListEditor list={editList} onClose={() => setEditList(null)} />}
      {menu.node}
    </aside>
  );
}
