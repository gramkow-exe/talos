import { useState } from 'react';
import { AlarmClock, ArrowUpRight, Calendar, ChevronRight, FileText, Flag, ListTree, Repeat, Trash2, ArrowRightLeft, Star, Copy } from 'lucide-react';
import { dayLabel } from '@talos/ui';
import { rruleLabel } from '@talos/core';
import { byId } from '../lib/store.ts';
import { children, deleteTask, lists, moveTask, remindersOf, tagsOf, toggleTask, today, updateTask, addDaysYmd, createTask, type Task, type List, type Note, listIcon } from '../lib/data.ts';
import { native } from '../lib/native.ts';
import { ui, useUI, openTaskInNote } from '../lib/ui-state.ts';
import { Checkbox, Pill, useMenu } from './ui.tsx';

export function TaskRow({ task, showList, depth = 0, draggable }: { task: Task; showList?: boolean; depth?: number; draggable?: boolean }) {
  const selected = useUI((s) => s.selected?.type === 'task' && s.selected.id === task.id);
  const [open, setOpen] = useState(true);
  const menu = useMenu();
  const subs = children(task.id);
  const done = task.status === 'done';
  const list = showList ? byId<List>('lists', task.list_id) : undefined;
  const tags = tagsOf('task', task.id);
  const rem = remindersOf('task', task.id).find((r) => r.status === 'pending');
  const d = today();
  const dueCls = task.due_date && !done ? (task.due_date < d ? 'late' : task.due_date === d ? 'soon' : '') : '';
  const subDone = subs.filter((s) => s.status === 'done').length;
  const fromNote = task.note_id ? byId<Note>('notes', task.note_id) : undefined;

  const toggle = async () => { if (!done) native.haptic(2); await toggleTask(task); };
  const ctx = (e: React.MouseEvent) => menu.open(e, [
    { label: 'Hoje', icon: <Calendar />, onClick: () => updateTask(task.id, { due_date: today() }) },
    { label: 'Amanhã', icon: <Calendar />, onClick: () => updateTask(task.id, { due_date: addDaysYmd(today(), 1) }) },
    { label: 'Próxima semana', icon: <Calendar />, onClick: () => updateTask(task.id, { due_date: addDaysYmd(today(), 7) }) },
    { label: 'Sem data', icon: <Calendar />, onClick: () => updateTask(task.id, { due_date: null, due_time: null }) },
    'sep',
    ...[3, 2, 1, 0].map((p) => ({ label: ['Sem prioridade', 'Prioridade baixa', 'Prioridade média', 'Prioridade alta'][p], icon: <Flag />, onClick: () => updateTask(task.id, { priority: p }) })),
    'sep',
    ...lists().filter((l) => l.id !== task.list_id).slice(0, 8).map((l) => ({ label: `Mover para ${l.name}`, icon: <ArrowRightLeft />, onClick: () => moveTask(task.id, l.id) })),
    'sep',
    { label: 'Adicionar subtarefa', icon: <ListTree />, onClick: async () => { const id = await createTask({ title: 'Nova subtarefa', parentId: task.id }); ui.select({ type: 'task', id }); } },
    { label: task.is_habit ? 'Deixar de ser hábito' : 'Transformar em hábito', icon: <Star />, onClick: () => updateTask(task.id, { is_habit: task.is_habit ? 0 : 1, rrule: task.rrule ?? 'FREQ=DAILY', due_date: task.due_date ?? today() }) },
    { label: 'Duplicar', icon: <Copy />, onClick: () => createTask({ title: task.title, listId: task.list_id, due: task.due_date, time: task.due_time, priority: task.priority, rrule: task.rrule }) },
    { label: 'Excluir', icon: <Trash2 />, danger: true, onClick: () => { deleteTask(task.id); ui.toast('Tarefa excluída'); } },
  ]);

  return (
    <>
      <div className={`task ${done ? 'done' : ''} ${selected ? 'selected' : ''}`} style={depth ? { marginLeft: depth * 28 } : undefined}
        draggable={draggable} onDragStart={(e) => { e.dataTransfer.setData('text/task', task.id); e.dataTransfer.effectAllowed = 'move'; }}
        onClick={() => ui.select({ type: 'task', id: task.id })} onContextMenu={ctx}>
        {subs.length > 0
          ? <button className="icon-btn" style={{ width: 14, height: 20, position: 'absolute', left: -12, top: 8 }} onClick={(e) => { e.stopPropagation(); setOpen(!open); }}><ChevronRight style={{ width: 12, transform: open ? 'rotate(90deg)' : undefined, transition: 'transform .12s' }} /></button>
          : null}
        <Checkbox done={done} priority={task.priority} onToggle={toggle} />
        <div className="task-body">
          <div className="task-title">
            {fromNote && <button className="go-line" title={`Ir para a linha na nota "${fromNote.title || 'Sem título'}"`} onClick={(e) => { e.stopPropagation(); openTaskInNote(fromNote.id, task.id); }}><ArrowUpRight /></button>}
            {task.title || <span className="faint">Sem título</span>}
          </div>
          {(task.due_date || list || tags.length || task.rrule || rem || subs.length || task.description) ? (
            <div className="task-meta">
              {task.due_date && <span className={`m ${dueCls}`}><Calendar />{dayLabel(task.due_date)}{task.due_time ? ` ${task.due_time}` : ''}</span>}
              {task.rrule && <span className="m"><Repeat />{rruleLabel(task.rrule)}</span>}
              {rem && <span className="m"><AlarmClock />{new Date(rem.remind_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>}
              {subs.length > 0 && <span className="m"><ListTree />{subDone}/{subs.length}</span>}
              {task.description && <span className="m"><FileText /></span>}
              {list && <span className="m">{listIcon(list)} {list.name}</span>}
              {tags.map((t) => <Pill key={t.id} name={t.name} color={t.color} />)}
            </div>
          ) : null}
        </div>
      </div>
      {open && subs.map((s) => <div key={s.id} className="task-sub"><TaskRow task={s} depth={0} /></div>)}
      {menu.node}
    </>
  );
}
