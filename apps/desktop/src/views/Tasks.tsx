import { useState } from 'react';
import { Inbox, Trash2, Pencil, LayoutList, Columns3, Flame, Hash, Plus, FileText, Hand } from 'lucide-react';
import { dayLabel, fromYmd, shortDate } from '@talos/ui';
import { byId, useData, ordCmp, rows } from '../lib/store.ts';
import { addDaysYmd, dueOn, eventsBetween, habits, habitStreak, lists, overdue, tasksOfList, today, updateTask, tasks, taggedWith, createTask, type List, type Task, type Tag, type Note, habitLogs, listIcon } from '../lib/data.ts';
import { mutate } from '../lib/store.ts';
import { remove, upsert } from '@talos/core';
import { TaskRow } from '../components/TaskRow.tsx';
import { QuickAdd } from '../components/QuickAdd.tsx';
import { Empty, PageHead, Seg, Modal, Checkbox } from '../components/ui.tsx';
import { EventRow } from './Today.tsx';
import { ui } from '../lib/ui-state.ts';
import { native } from '../lib/native.ts';

export function UpcomingView() {
  const [mode, setMode] = useState<'list' | 'columns'>((localStorage.getItem('talos.upcoming') as any) ?? 'list');
  const setM = (m: 'list' | 'columns') => { localStorage.setItem('talos.upcoming', m); setMode(m); };
  const days = useData(() => Array.from({ length: 14 }, (_, i) => addDaysYmd(today(), i)).map((d) => ({
    d, tasks: dueOn(d), events: eventsBetween(fromYmd(d), fromYmd(addDaysYmd(d, 1))),
  })), []);
  const late = useData(() => overdue(), []);
  const drop = (d: string) => (e: React.DragEvent) => { const id = e.dataTransfer.getData('text/task'); if (id) { native.haptic(1); updateTask(id, { due_date: d }); } };

  return (
    <>
      <PageHead title="Próximos" sub="Os próximos 14 dias">
        <Seg value={mode} onChange={setM} options={[['list', 'Lista'], ['columns', 'Colunas']]} />
      </PageHead>
      {mode === 'columns' ? (
        <div className="columns">
          {late.length > 0 && <Column title="Atrasadas" meta={String(late.length)}>{late.map((t) => <TaskRow key={t.id} task={t} draggable />)}</Column>}
          {days.map(({ d, tasks, events }) => (
            <Column key={d} title={dayLabel(d)} meta={shortDate(d)} onDrop={drop(d)}>
              {events.map((e) => <EventRow key={e.id + e.occ} e={e} />)}
              {tasks.map((t) => <TaskRow key={t.id} task={t} draggable />)}
              <QuickAdd due={d} placeholder="Adicionar" />
            </Column>
          ))}
        </div>
      ) : (
        <div className="page">
          {late.length > 0 && <div className="section"><div className="section-head"><h3 style={{ color: 'var(--danger)' }}>Atrasadas</h3><span className="meta">{late.length}</span></div>{late.map((t) => <TaskRow key={t.id} task={t} showList draggable />)}</div>}
          {days.map(({ d, tasks, events }) => (
            <div key={d} className="section" onDragOver={(e) => e.preventDefault()} onDrop={drop(d)}>
              <div className="section-head"><h3>{dayLabel(d)}</h3><span className="meta">{shortDate(d)}{tasks.length + events.length ? ` · ${tasks.length + events.length}` : ''}</span></div>
              {events.map((e) => <EventRow key={e.id + e.occ} e={e} />)}
              {tasks.map((t) => <TaskRow key={t.id} task={t} showList draggable />)}
              <QuickAdd due={d} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Column({ title, meta, children, onDrop }: { title: string; meta?: string; children: React.ReactNode; onDrop?: (e: React.DragEvent) => void }) {
  const [over, setOver] = useState(false);
  return (
    <div className={`column ${over ? 'drop' : ''}`} onDragOver={(e) => { if (onDrop) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { setOver(false); onDrop?.(e); }}>
      <h4>{title}{meta && <span className="meta">{meta}</span>}</h4>
      {children}
    </div>
  );
}

const STATUS: [string, string][] = [['todo', 'A fazer'], ['doing', 'Fazendo'], ['done', 'Feito']];

export function ListView({ id }: { id?: string | null }) {
  const list = useData(() => (id ? byId<List>('lists', id) : lists().find((l) => l.system_key === 'inbox')), [id]);
  const [mode, setMode] = useState<'list' | 'kanban'>('list');
  const [showDone, setShowDone] = useState(false);
  const [edit, setEdit] = useState(false);
  const items = useData(() => (list ? tasksOfList(list.id, { done: true }) : []), [list?.id]);
  if (!list) return <Empty title="Lista não encontrada" />;
  const open = items.filter((t) => t.status !== 'done');
  const done = items.filter((t) => t.status === 'done').sort((a, b) => ((a.completed_at ?? '') < (b.completed_at ?? '') ? 1 : -1));
  const isInbox = list.system_key === 'inbox';
  return (
    <>
      <PageHead title={<span>{isInbox ? <Inbox size={26} style={{ verticalAlign: -3, marginRight: 8 }} /> : <span style={{ marginRight: 8 }}>{listIcon(list)}</span>}{list.name}</span>} sub={`${open.length} abertas`}>
        <Seg value={mode} onChange={setMode} options={[['list', 'Lista'], ['kanban', 'Kanban']]} />
        {!isInbox && <button className="icon-btn" title="Editar lista" onClick={() => setEdit(true)}><Pencil /></button>}
      </PageHead>
      {mode === 'kanban' ? (
        <div className="columns">
          {STATUS.map(([s, label]) => {
            const col = items.filter((t) => (t.status === s) || (s === 'todo' && !['doing', 'done'].includes(t.status)));
            return (
              <Column key={s} title={label} meta={String(col.length)} onDrop={(e) => { const tid = e.dataTransfer.getData('text/task'); if (tid) { native.haptic(1); updateTask(tid, { status: s, completed_at: s === 'done' ? new Date().toISOString() : null }); } }}>
                {col.map((t) => <TaskRow key={t.id} task={t} draggable />)}
                {s === 'todo' && <QuickAdd listId={list.id} placeholder="Adicionar" />}
              </Column>
            );
          })}
        </div>
      ) : (
        <div className="page">
          <GroupedBySource tasks={open} footer={<QuickAdd listId={list.id} />} />
          {done.length > 0 && (
            <div className="section">
              <div className="section-head"><h3 className="muted">Concluídas</h3><span className="meta">{done.length}</span>
                <button className="btn sm ghost right" onClick={() => setShowDone(!showDone)}>{showDone ? 'Ocultar' : 'Mostrar'}</button></div>
              {showDone && done.slice(0, 100).map((t) => <TaskRow key={t.id} task={t} />)}
            </div>
          )}
        </div>
      )}
      {edit && <ListEditor list={list} onClose={() => setEdit(false)} />}
    </>
  );
}

/**
 * Open tasks split by where they came from: typed directly ("Adicionadas manualmente") or written in a note
 * (one group per note, titled with the note's name; the header opens it). Flat when nothing comes from a note.
 */
function GroupedBySource({ tasks: ts, footer }: { tasks: Task[]; footer: React.ReactNode }) {
  const groups = useData(() => {
    const manual = ts.filter((t) => !t.note_id || !byId('notes', t.note_id));
    const byNote = new Map<string, Task[]>();
    for (const t of ts) if (t.note_id && byId('notes', t.note_id)) byNote.set(t.note_id, [...(byNote.get(t.note_id) ?? []), t]);
    // Notes in the order their first task shows up in the list.
    const notes = [...byNote.entries()].map(([id, items]) => ({ id, title: byId<Note>('notes', id)?.title || 'Sem título', items }));
    return { manual, notes };
  }, [ts]);
  if (!groups.notes.length) return <div className="section">{ts.map((t) => <TaskRow key={t.id} task={t} />)}{footer}</div>;
  return (
    <>
      <div className="section">
        <div className="section-head"><Hand size={13} className="faint" style={{ alignSelf: 'center' }} /><h3>Adicionadas manualmente</h3><span className="meta">{groups.manual.length}</span></div>
        {groups.manual.map((t) => <TaskRow key={t.id} task={t} />)}
        {footer}
      </div>
      {groups.notes.map((g) => (
        <div className="section" key={g.id}>
          <div className="section-head clickable" title="Abrir a nota" onClick={() => ui.go({ view: 'notes', id: g.id })}>
            <FileText size={13} className="faint" style={{ alignSelf: 'center' }} /><h3>{g.title}</h3><span className="meta">{g.items.length}</span>
          </div>
          {g.items.map((t) => <TaskRow key={t.id} task={t} />)}
        </div>
      ))}
    </>
  );
}

const ICONS = ['📋', '📥', '💼', '🏠', '🛒', '📚', '💡', '🎯', '💰', '🧾', '🚚', '🏭', '📞', '✈️', '❤️', '🧪'];
export function ListEditor({ list, onClose }: { list?: List; onClose: () => void }) {
  const [name, setName] = useState(list?.name ?? '');
  const [icon, setIcon] = useState(list?.icon ?? '📋');
  const save = async () => {
    if (!name.trim()) return;
    if (list) await mutate([upsert('lists', list.id, { name, icon })]);
    else { const { createList } = await import('../lib/data.ts'); const id = await createList(name, icon); ui.go({ view: 'list', id }); }
    onClose();
  };
  return (
    <Modal title={list ? 'Editar lista' : 'Nova lista'} onClose={onClose}>
      <input className="input" autoFocus value={name} placeholder="Nome da lista" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <label className="label">Ícone</label>
      <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>{ICONS.map((i) => <button key={i} className={`chip ${icon === i ? 'on' : ''}`} style={{ fontSize: 16 }} onClick={() => setIcon(i)}>{i}</button>)}</div>
      <div className="modal-actions">
        {list && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={async () => {
          if (!(await native.confirm(`Excluir a lista "${list.name}"? As tarefas abertas vão para a Inbox.`))) return;
          const inbox = lists().find((l) => l.system_key === 'inbox');
          await mutate([remove('lists', list.id), ...tasks().filter((t) => t.list_id === list.id).map((t) => upsert('tasks', t.id, { list_id: inbox?.id ?? 'list_inbox' }))]);
          ui.go({ view: 'inbox' }); onClose();
        }}><Trash2 />Excluir</button>}
        <button className="btn" onClick={onClose}>Cancelar</button>
        <button className="btn primary" onClick={save}>Salvar</button>
      </div>
    </Modal>
  );
}

export function HabitsView() {
  const items = useData(() => habits().map((h) => {
    const logs = new Set(habitLogs(h.id));
    const days = Array.from({ length: 70 }, (_, i) => addDaysYmd(today(), i - 69)).map((d) => logs.has(d));
    return { h, s: habitStreak(h.id), days };
  }), []);
  const [v, setV] = useState('');
  return (
    <>
      <PageHead title="Hábitos" sub="Sequências e constância" />
      <div className="page">
        <div className="cards" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
          {items.map(({ h, s, days }) => (
            <div key={h.id} className="tile" onClick={() => ui.select({ type: 'task', id: h.id })}>
              <div className="ttl"><Checkbox done={s.doneToday} square onToggle={() => { if (!s.doneToday) { native.haptic(2); import('../lib/data.ts').then((m) => m.toggleTask(h)); } }} /><span className="grow ellipsis">{h.title}</span>
                <span className="streak"><Flame size={13} />{s.streak}</span></div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(14, 1fr)', gap: 3 }}>
                {days.map((on, i) => <i key={i} style={{ aspectRatio: '1', borderRadius: 3, background: on ? 'var(--success)' : 'var(--surface-hover)' }} />)}
              </div>
              <div className="desc">{s.total} dias no total{h.habit_target ? ` · meta ${s.total}/${h.habit_target}` : ''}</div>
            </div>
          ))}
        </div>
        <div className="add-row" style={{ marginTop: 14 }}><span className="plus"><Plus size={16} /></span>
          <input value={v} placeholder="Novo hábito (ex.: Ler 20 minutos)" onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { createTask({ title: v, isHabit: true, rrule: 'FREQ=DAILY', due: today() }); setV(''); } }} /></div>
        {!items.length && <Empty title="Nenhum hábito ainda" hint="Crie um acima ou transforme uma tarefa em hábito pelo menu de contexto." />}
      </div>
    </>
  );
}

export function TagView({ id }: { id: string }) {
  const tag = useData(() => byId<Tag>('tags', id), [id]);
  const items = useData(() => {
    const links = taggedWith(id);
    return {
      tasks: links.filter((l) => l.entity_type === 'task').map((l) => byId<Task>('tasks', l.entity_id)).filter((t): t is Task => !!t && t.status !== 'done'),
      notes: links.filter((l) => l.entity_type === 'note').map((l) => byId<any>('notes', l.entity_id)).filter(Boolean),
    };
  }, [id]);
  if (!tag) return <Empty title="Tag não encontrada" />;
  return (
    <>
      <PageHead title={<><Hash size={26} style={{ verticalAlign: -3 }} />{tag.name}</>} sub={`${items.tasks.length} tarefas · ${items.notes.length} notas`}>
        <button className="btn sm danger" onClick={async () => { if (await native.confirm('Excluir esta tag?')) { await mutate([remove('tags', id), ...rows('entity_tags').filter((e) => e.tag_id === id).map((e) => remove('entity_tags', e.id))]); ui.go({ view: 'today' }); } }}><Trash2 />Excluir</button>
      </PageHead>
      <div className="page">
        <div className="section">{items.tasks.sort(ordCmp).map((t) => <TaskRow key={t.id} task={t} showList />)}</div>
        {items.notes.length > 0 && <div className="section"><div className="section-head"><h3>Notas</h3></div>
          {items.notes.map((n: any) => <div key={n.id} className="note-item" onClick={() => ui.go({ view: 'notes', id: n.id })}><div className="t">{n.icon} {n.title || 'Sem título'}</div></div>)}</div>}
      </div>
    </>
  );
}
