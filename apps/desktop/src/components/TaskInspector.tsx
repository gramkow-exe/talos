import { useState } from 'react';
import { X, Calendar, Clock, Flag, Repeat, AlarmClock, List as ListIcon, Hash, Trash2, FileText, ListTree, Star } from 'lucide-react';
import { rruleLabel } from '@talos/core';
import { byId, useData } from '../lib/store.ts';
import { addTag, children, deleteTask, habitStreak, lists, remindersOf, removeTag, setTaskReminder, tagsOf, updateTask, createTask, tags as allTags, listIcon, type Task, type Note } from '../lib/data.ts';
import { ui } from '../lib/ui-state.ts';
import { EditableText, Pill } from './ui.tsx';
import { TaskRow } from './TaskRow.tsx';
import { QuickAdd } from './QuickAdd.tsx';

const RRULES: [string, string][] = [['', 'Não repete'], ['FREQ=DAILY', 'Todo dia'], ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Dias úteis'], ['FREQ=WEEKLY', 'Toda semana'], ['FREQ=MONTHLY', 'Todo mês'], ['FREQ=YEARLY', 'Todo ano']];

export function TaskInspector({ id }: { id: string }) {
  const task = useData(() => byId<Task>('tasks', id), [id]);
  const subs = useData(() => children(id), [id]);
  const tags = useData(() => tagsOf('task', id), [id]);
  const rem = useData(() => remindersOf('task', id).find((r) => r.status === 'pending'), [id]);
  const note = useData(() => (task?.note_id ? byId<Note>('notes', task.note_id) : undefined), [task?.note_id]);
  const [tagInput, setTagInput] = useState('');
  if (!task) return <div className="inspector"><div className="empty">Tarefa não encontrada</div></div>;
  const set = (f: Partial<Task>) => updateTask(task.id, f);
  const remLocal = rem ? toLocalInput(rem.remind_at) : '';
  const habit = task.is_habit ? habitStreak(task.id) : null;

  return (
    <div className="inspector">
      <div className="row" style={{ marginBottom: 10 }}>
        <span className="chip">{listIcon(byId<any>('lists', task.list_id))} {byId<any>('lists', task.list_id)?.name ?? 'Inbox'}</span>
        <div className="grow" />
        <button className="icon-btn" title="Excluir" onClick={() => { deleteTask(task.id); ui.select(null); }}><Trash2 /></button>
        <button className="icon-btn" onClick={() => ui.select(null)}><X /></button>
      </div>
      <EditableText className="inspector-title" value={task.title} onCommit={(v) => set({ title: v })} multiline />
      {habit && <div className="streak" style={{ margin: '6px 0' }}>🔥 {habit.streak} seguidos · {habit.total} no total</div>}

      <div style={{ marginTop: 14 }}>
        <div className="field-row"><span><Calendar size={14} />Data</span>
          <input className="input" type="date" value={task.due_date ?? ''} onChange={(e) => set({ due_date: e.target.value || null })} /></div>
        <div className="field-row"><span><Clock size={14} />Horário</span>
          <input className="input" type="time" value={task.due_time ?? ''} onChange={(e) => set({ due_time: e.target.value || null })} /></div>
        <div className="field-row"><span><AlarmClock size={14} />Lembrete</span>
          <div className="row"><input className="input" type="datetime-local" value={remLocal} onChange={(e) => setTaskReminder(task, e.target.value ? new Date(e.target.value).toISOString() : null)} />
            {task.due_date && !rem && <button className="btn sm" onClick={() => setTaskReminder(task, new Date(`${task.due_date}T${task.due_time ?? '09:00'}:00`).toISOString())}>No horário</button>}</div></div>
        <div className="field-row"><span><Repeat size={14} />Repetir</span>
          <select className="input" value={RRULES.some(([v]) => v === (task.rrule ?? '')) ? task.rrule ?? '' : task.rrule ?? ''} onChange={(e) => set({ rrule: e.target.value || null, ...(e.target.value && !task.due_date ? { due_date: new Date().toISOString().slice(0, 10) } : {}) })}>
            {RRULES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            {task.rrule && !RRULES.some(([v]) => v === task.rrule) && <option value={task.rrule}>{rruleLabel(task.rrule)}</option>}
          </select></div>
        <div className="field-row"><span><Flag size={14} />Prioridade</span>
          <div className="seg">{[0, 1, 2, 3].map((p) => <button key={p} className={task.priority === p ? 'on' : ''} onClick={() => set({ priority: p })}>{['—', 'Baixa', 'Média', 'Alta'][p]}</button>)}</div></div>
        <div className="field-row"><span><ListIcon size={14} />Lista</span>
          <select className="input" value={task.list_id} onChange={(e) => set({ list_id: e.target.value })}>
            {lists().map((l) => <option key={l.id} value={l.id}>{listIcon(l)} {l.name}</option>)}
          </select></div>
        <div className="field-row"><span><Star size={14} />Hábito</span>
          <div><button className={`switch ${task.is_habit ? 'on' : ''}`} onClick={() => set({ is_habit: task.is_habit ? 0 : 1, ...(task.is_habit ? {} : { rrule: task.rrule ?? 'FREQ=DAILY', due_date: task.due_date ?? new Date().toISOString().slice(0, 10) }) })} /></div></div>
        <div className="field-row" style={{ alignItems: 'flex-start', paddingTop: 6 }}><span style={{ paddingTop: 6 }}><Hash size={14} />Tags</span>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {tags.map((t) => <span key={t.id} onClick={() => removeTag('task', task.id, t.id)} title="Remover"><Pill name={t.name} color={t.color} /></span>)}
            <input className="input" list="tag-list" style={{ width: 120, height: 26 }} placeholder="+ tag" value={tagInput} onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && tagInput.trim()) { addTag('task', task.id, tagInput.trim().replace(/^#/, '')); setTagInput(''); } }} />
            <datalist id="tag-list">{allTags().map((t) => <option key={t.id} value={t.name} />)}</datalist>
          </div></div>
      </div>

      <label className="label"><FileText size={12} /> Notas</label>
      <EditableText className="input" value={task.description} onCommit={(v) => set({ description: v })} placeholder="Detalhes, links, contexto…" multiline />
      {note && <button className="chip" style={{ marginTop: 8 }} onClick={() => ui.go({ view: 'notes', id: note.id })}><FileText />{note.title || 'Nota'}</button>}

      <label className="label"><ListTree size={12} /> Subtarefas {subs.length ? `· ${subs.filter((s) => s.status === 'done').length}/${subs.length}` : ''}</label>
      {subs.map((s) => <TaskRow key={s.id} task={s} />)}
      <SubtaskAdd parent={task} />
    </div>
  );
}

function SubtaskAdd({ parent }: { parent: Task }) {
  const [v, setV] = useState('');
  return (
    <div className="add-row"><span className="plus">+</span>
      <input value={v} placeholder="Adicionar subtarefa" onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { createTask({ title: v, parentId: parent.id }); setV(''); } }} /></div>
  );
}

export function toLocalInput(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export { QuickAdd };
