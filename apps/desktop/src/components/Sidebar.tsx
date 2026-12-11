import { useState } from 'react';
import { ListChecks, Sun, CalendarRange, Inbox, Calendar, Flame, FileText, Hash, Plus, Search, Bot, Workflow, MessageSquare, LayoutDashboard, Settings, BookText, Wand2, History, CheckCircle2, Plug, Star, ChevronRight, Folder as FolderIcon, Pin } from 'lucide-react';
import { useData } from '../lib/store.ts';
import { byId } from '../lib/store.ts';
import { dueOn, favorites, folders, listCount, lists, overdue, today, tags, inbox, deleteFolder, renameFolder, type Folder, type Note, type List } from '../lib/data.ts';
import { useFetch } from '../lib/automation.ts';
import { connection } from '../lib/api.ts';
import { ui, useUI, type Route } from '../lib/ui-state.ts';
import { useMenu } from './ui.tsx';
import { ListEditor } from '../views/Tasks.tsx';
import { newFolder } from '../views/Notes.tsx';
import { native } from '../lib/native.ts';
import { useSyncExternalStore } from 'react';
import { pillFor } from '@talos/ui';

function Item({ icon, label, route, count, hot, emoji, onContext, indent = 0 }: { icon?: any; label: string; route: Route; count?: number; hot?: boolean; emoji?: string | null; onContext?: (e: React.MouseEvent) => void; indent?: number }) {
  const cur = useUI((s) => s.route);
  const active = cur.view === route.view && (route.id === undefined || cur.id === route.id) && (route.q === undefined || cur.q === route.q);
  const Icon = icon;
  return (
    <div className={`nav-item ${active ? 'active' : ''}`} style={indent ? { paddingLeft: 10 + indent * 14 } : undefined} onClick={() => ui.go(route)} onContextMenu={onContext}
      onDragOver={(e) => { if (route.view === 'list' || route.view === 'inbox') e.preventDefault(); }}
      onDrop={(e) => { const tid = e.dataTransfer.getData('text/task'); const lid = route.view === 'inbox' ? inbox()?.id : route.id; if (tid && lid) { native.haptic(1); import('../lib/data.ts').then((m) => m.moveTask(tid, lid)); } }}>
      {emoji && !/^[a-z_]+$/.test(emoji) ? <span className="emoji">{emoji}</span> : Icon ? <Icon /> : <span className="emoji"><span className="dot" style={{ background: pillFor(label).fgDark, width: 8, height: 8 }} /></span>}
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

export function Sidebar() {
  const counts = useData(() => ({ today: dueOn(today()).length + overdue().length, late: overdue().length, inbox: inbox() ? listCount(inbox()!.id) : 0 }), []);
  const ls = useData(() => lists().filter((l) => l.system_key !== 'inbox').map((l) => ({ l, n: listCount(l.id) })), []);
  const fs = useData(() => folders(), []);
  const tg = useData(() => tags(), []);
  const favs = useData(() => favorites().map((f) => ({ f, e: f.entity_type === 'note' ? byId<Note>('notes', f.entity_id) : f.entity_type === 'list' ? byId<List>('lists', f.entity_id) : undefined })).filter((x) => x.e), []);
  const { data: approvals } = useFetch<any[]>('/approvals?status=pending', ['approval.']);
  const { data: unseen } = useFetch<any[]>('/runs?unseen=1&limit=50', ['run.finished', 'runs.']);
  const online = useSyncExternalStore((f) => { connection.subs.add(f); return () => { connection.subs.delete(f); }; }, () => connection.online);
  const [newList, setNewList] = useState(false);
  const [editList, setEditList] = useState<List | null>(null);
  const menu = useMenu();
  const recording = useUI((s) => s.recording);

  const folderTree = (parent: string | null, depth: number): React.ReactNode => fs.filter((f) => (f.parent_id ?? null) === parent).map((f: Folder) => (
    <div key={f.id}>
      <Item icon={FolderIcon} label={f.name} route={{ view: 'notes', q: f.id }} indent={depth}
        onContext={(e) => menu.open(e, [
          { label: 'Nova subpasta', onClick: () => newFolder(f.id) },
          { label: 'Renomear', onClick: () => { const n = prompt('Nome da pasta', f.name); if (n?.trim()) renameFolder(f.id, n.trim()); } },
          { label: 'Excluir pasta', danger: true, onClick: async () => { if (await native.confirm(`Excluir a pasta "${f.name}"? As notas sobem um nível.`)) deleteFolder(f.id); } },
        ])} />
      {folderTree(f.id, depth + 1)}
    </div>
  ));

  return (
    <aside className="sidebar">
      <div className="side-top drag" onMouseDown={() => native.startDragging()} />
      <div className="side-search" onClick={() => native.toggleLauncher().then(() => { if (!('__TAURI_INTERNALS__' in window)) ui.go({ view: 'search' }); })}><Search size={14} />Buscar ou criar<kbd>⌥ Espaço</kbd></div>
      <div className="scroll">
        <Item icon={Sun} label="Hoje" route={{ view: 'today' }} count={counts.today} hot={counts.late > 0} />
        <Item icon={CalendarRange} label="Próximos" route={{ view: 'upcoming' }} />
        <Item icon={ListChecks} label="Resumo" route={{ view: 'overview' }} />
        <Item icon={Inbox} label="Inbox" route={{ view: 'inbox' }} count={counts.inbox} />
        <Item icon={Calendar} label="Calendário" route={{ view: 'calendar' }} />
        <Item icon={Flame} label="Hábitos" route={{ view: 'habits' }} />
        <Item icon={FileText} label="Notas" route={{ view: 'notes', q: 'all' }} />

        {favs.length > 0 && <Section title="Favoritos" id="fav">
          {favs.map(({ f, e }) => <Item key={f.id} icon={Star} emoji={(e as any).icon} label={(e as any).title ?? (e as any).name ?? 'Sem título'} route={f.entity_type === 'note' ? { view: 'notes', id: f.entity_id } : { view: 'list', id: f.entity_id }} />)}
        </Section>}

        <Section title="Listas" id="lists" onAdd={() => setNewList(true)}>
          {ls.map(({ l, n }) => <Item key={l.id} emoji={l.icon} label={l.name} route={{ view: 'list', id: l.id }} count={n}
            onContext={(e) => menu.open(e, [{ label: 'Editar lista', onClick: () => setEditList(l) }, { label: 'Favoritar', onClick: () => import('../lib/data.ts').then((m) => m.toggleFavorite('list', l.id)) }])} />)}
        </Section>

        <Section title="Pastas" id="folders" onAdd={() => newFolder(null)}>
          <Item icon={Pin} label="Fixadas" route={{ view: 'notes', q: 'pinned' }} />
          {folderTree(null, 0)}
        </Section>

        {tg.length > 0 && <Section title="Tags" id="tags">
          {tg.map((t) => <Item key={t.id} icon={Hash} label={t.name} route={{ view: 'tag', id: t.id }} />)}
        </Section>}

        <Section title="Automação" id="auto">
          <Item icon={LayoutDashboard} label="Painel" route={{ view: 'dashboard' }} />
          <Item icon={MessageSquare} label="Chat" route={{ view: 'chat' }} />
          <Item icon={Bot} label="Agentes" route={{ view: 'agents' }} />
          <Item icon={Workflow} label="Fluxos" route={{ view: 'flows' }} />
          <Item icon={BookText} label="Prompts" route={{ view: 'prompts' }} />
          <Item icon={Wand2} label="Skills" route={{ view: 'skills' }} />
          <Item icon={History} label="Execuções" route={{ view: 'runs' }} count={unseen?.length} />
          <Item icon={CheckCircle2} label="Aprovações" route={{ view: 'approvals' }} count={approvals?.filter((a) => a.kind !== 'result').length || undefined} hot={!!approvals?.some((a) => a.kind !== 'result')} />
          <Item icon={Plug} label="Integrações" route={{ view: 'integrations' }} />
        </Section>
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
