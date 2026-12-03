// Domain operations shared by every client. They don't touch a database: they return the
// mutations to apply, so the Mac (directly) and phones (through their outbox) behave identically.
import { uuidv7 } from './ids.ts';
import { nextDate } from './rrule.ts';
import { keyBetween } from './order.ts';

export interface Mutation {
  /** unique id of this mutation (idempotency) */
  mid: string;
  table: string;
  id: string;
  op: 'upsert' | 'delete';
  fields?: Record<string, unknown>;
  /** HLC of the change; filled by the client clock when queued */
  hlc?: string;
}

export const upsert = (table: string, id: string, fields: Record<string, unknown>): Mutation => ({ mid: uuidv7(), table, id, op: 'upsert', fields });
export const remove = (table: string, id: string): Mutation => ({ mid: uuidv7(), table, id, op: 'delete' });

export interface TaskRow {
  id: string; list_id: string; parent_id: string | null; note_id: string | null; title: string; description: string;
  status: string; priority: number; due_date: string | null; due_time: string | null; start_at: string | null; end_at: string | null;
  rrule: string | null; is_habit: number; habit_target: number | null; completed_at: string | null; ord: string;
}
export interface ReminderRow { id: string; target_type: string | null; target_id: string | null; title: string; body: string; remind_at: string; rrule: string | null; status: string }

const localYmd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Complete / reopen a task. Completing a repeating task (rrule + due date) creates the next
 * occurrence right after it (with its reminder shifted by the same number of days), like Obsidian
 * Tasks / Things. Habits also log the day.
 */
export function toggleTask(task: TaskRow, done: boolean, opts: { now?: Date; reminders?: ReminderRow[]; nextSiblingOrd?: string | null } = {}): Mutation[] {
  const now = opts.now ?? new Date();
  const out: Mutation[] = [];
  if (!done) {
    out.push(upsert('tasks', task.id, { status: 'todo', completed_at: null }));
    return out;
  }
  out.push(upsert('tasks', task.id, { status: 'done', completed_at: now.toISOString() }));
  for (const r of opts.reminders ?? []) if (r.status === 'pending') out.push(upsert('reminders', r.id, { status: 'done' }));
  if (task.is_habit) out.push(upsert('habit_logs', `hl_${task.id}_${localYmd(now)}`, { task_id: task.id, date: localYmd(now), value: 1 }));

  if (task.rrule && task.due_date) {
    const next = nextDate(task.rrule, task.due_date, task.is_habit ? localYmd(now) : task.due_date);
    if (next) {
      const id = uuidv7();
      const shiftDays = Math.round((Date.parse(next) - Date.parse(task.due_date)) / 86400_000);
      out.push(upsert('tasks', id, {
        list_id: task.list_id, parent_id: task.parent_id, note_id: task.note_id, title: task.title, description: task.description,
        status: 'todo', priority: task.priority, due_date: next, due_time: task.due_time, rrule: task.rrule,
        is_habit: task.is_habit, habit_target: task.habit_target, completed_at: null,
        ord: keyBetween(task.ord, opts.nextSiblingOrd ?? null),
      }));
      for (const r of opts.reminders ?? []) {
        const at = new Date(Date.parse(r.remind_at) + shiftDays * 86400_000).toISOString();
        out.push(upsert('reminders', uuidv7(), { target_type: 'task', target_id: id, title: r.title, body: r.body, remind_at: at, rrule: null, status: 'pending' }));
      }
    }
  }
  return out;
}
