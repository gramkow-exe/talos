// Domain writes. Everything goes through applyLocal (local SQLite + outbox), so it works offline and
// matches what the Mac does (completion/recurrence via core toggleTask).
import { joinId, keyBetween, remove, toggleTask, upsert, uuidv7, type Mutation, type ReminderRow, type TaskRow } from '@talos/core';
import { all, one, type Row } from './db';
import { applyLocal, nowIso } from './mutate';

export const INBOX_ID = 'list_inbox';

export function inboxId(): string {
  return one<Row>(`SELECT id FROM lists WHERE system_key = 'inbox' AND deleted_at IS NULL`)?.id
    ?? one<Row>(`SELECT id FROM lists WHERE id = ? AND deleted_at IS NULL`, INBOX_ID)?.id
    ?? ensureInbox();
}
function ensureInbox(): string {
  applyLocal([upsert('lists', INBOX_ID, { name: 'Inbox', icon: 'tray', ord: '0V', system_key: 'inbox' })]);
  return INBOX_ID;
}

const lastOrd = (sql: string, ...p: (string | null)[]) => one<Row>(sql, ...p)?.ord ?? null;

function nextTaskOrd(listId: string, parentId: string | null): string {
  const last = parentId
    ? lastOrd(`SELECT max(ord) AS ord FROM tasks WHERE parent_id = ?`, parentId)
    : lastOrd(`SELECT max(ord) AS ord FROM tasks WHERE list_id = ? AND parent_id IS NULL`, listId);
  return keyBetween(last, null);
}

export interface NewTask {
  title: string; listId?: string; parentId?: string | null; noteId?: string | null; description?: string;
  priority?: number; dueDate?: string | null; dueTime?: string | null; rrule?: string | null; isHabit?: boolean; remindAt?: Date | null;
}

export function createTask(t: NewTask): string {
  const id = uuidv7();
  const listId = t.listId ?? inboxId();
  const ms: Mutation[] = [upsert('tasks', id, {
    list_id: listId, parent_id: t.parentId ?? null, note_id: t.noteId ?? null, title: t.title.trim(), description: t.description ?? '',
    status: 'todo', priority: t.priority ?? 0, due_date: t.dueDate ?? null, due_time: t.dueTime ?? null, rrule: t.rrule ?? null,
    is_habit: t.isHabit ? 1 : 0, ord: nextTaskOrd(listId, t.parentId ?? null),
  })];
  if (t.remindAt) ms.push(upsert('reminders', uuidv7(), { target_type: 'task', target_id: id, title: t.title.trim(), body: '', remind_at: t.remindAt.toISOString(), status: 'pending' }));
  applyLocal(ms);
  return id;
}

export function updateTask(id: string, fields: Partial<TaskRow>) {
  applyLocal([upsert('tasks', id, fields as Record<string, unknown>)]);
  // Keep the reminder title in sync with the task.
  if (fields.title) {
    const rs = all<Row>(`SELECT id FROM reminders WHERE target_type = 'task' AND target_id = ? AND status = 'pending' AND deleted_at IS NULL`, id);
    if (rs.length) applyLocal(rs.map((r) => upsert('reminders', r.id, { title: fields.title })));
  }
}

export const getTask = (id: string) => one<TaskRow & Row>('SELECT * FROM tasks WHERE id = ?', id);

/** Complete / reopen with the shared core logic (recurrence, habit logs, reminders). */
export function setTaskDone(taskId: string, done: boolean) {
  const task = getTask(taskId);
  if (!task) return;
  const reminders = all<ReminderRow>(`SELECT * FROM reminders WHERE target_type = 'task' AND target_id = ? AND deleted_at IS NULL`, taskId);
  const next = task.parent_id
    ? one<Row>('SELECT min(ord) AS ord FROM tasks WHERE parent_id = ? AND ord > ? AND deleted_at IS NULL', task.parent_id, task.ord)
    : one<Row>('SELECT min(ord) AS ord FROM tasks WHERE list_id = ? AND parent_id IS NULL AND ord > ? AND deleted_at IS NULL', task.list_id, task.ord);
  applyLocal(toggleTask(task, done, { reminders, nextSiblingOrd: next?.ord ?? null }));
}

export function deleteTask(id: string) {
  const ids = [id, ...all<Row>('SELECT id FROM tasks WHERE parent_id = ? AND deleted_at IS NULL', id).map((r) => r.id)];
  const ms: Mutation[] = [];
  for (const t of ids) {
    ms.push(remove('tasks', t));
    for (const r of all<Row>(`SELECT id FROM reminders WHERE target_type = 'task' AND target_id = ? AND deleted_at IS NULL`, t)) ms.push(remove('reminders', r.id));
    for (const b of all<Row>(`SELECT id FROM blocks WHERE ref_type = 'task' AND ref_id = ? AND deleted_at IS NULL`, t)) ms.push(remove('blocks', b.id));
  }
  applyLocal(ms);
}

export function taskReminder(taskId: string): Row | null {
  return one<Row>(`SELECT * FROM reminders WHERE target_type = 'task' AND target_id = ? AND status = 'pending' AND deleted_at IS NULL ORDER BY remind_at LIMIT 1`, taskId);
}

/** Sets (or clears with null) the task's reminder. */
export function setTaskReminder(taskId: string, at: Date | null) {
  const task = getTask(taskId);
  if (!task) return;
  const cur = taskReminder(taskId);
  if (!at) { if (cur) applyLocal([remove('reminders', cur.id)]); return; }
  if (cur) applyLocal([upsert('reminders', cur.id, { remind_at: at.toISOString(), title: task.title, snoozed_until: null, status: 'pending' })]);
  else applyLocal([upsert('reminders', uuidv7(), { target_type: 'task', target_id: taskId, title: task.title, body: '', remind_at: at.toISOString(), status: 'pending' })]);
}

export function snoozeReminder(id: string, minutes = 10) {
  applyLocal([upsert('reminders', id, { remind_at: new Date(Date.now() + minutes * 60_000).toISOString(), status: 'pending', snoozed_until: null })]);
}

export function completeReminder(id: string) {
  const r = one<Row>('SELECT * FROM reminders WHERE id = ?', id);
  if (!r) return;
  if (r.target_type === 'task' && r.target_id) setTaskDone(r.target_id, true);
  else applyLocal([upsert('reminders', id, { status: 'done' })]);
}

// ── tags ──────────────────────────────────────────────────────────────────
export function createTag(name: string, color?: string | null): string {
  const existing = one<Row>('SELECT id FROM tags WHERE lower(name) = lower(?) AND deleted_at IS NULL', name.trim());
  if (existing) return existing.id;
  const id = uuidv7();
  applyLocal([upsert('tags', id, { name: name.trim(), color: color ?? null })]);
  return id;
}

export function setEntityTag(entityType: string, entityId: string, tagId: string, on: boolean) {
  const id = joinId(entityType, entityId, tagId);
  applyLocal([on ? upsert('entity_tags', id, { entity_type: entityType, entity_id: entityId, tag_id: tagId }) : remove('entity_tags', id)]);
}

// ── lists ─────────────────────────────────────────────────────────────────
export function createList(name: string, color?: string | null): string {
  const id = uuidv7();
  const last = lastOrd('SELECT max(ord) AS ord FROM lists WHERE deleted_at IS NULL');
  applyLocal([upsert('lists', id, { name: name.trim(), color: color ?? null, ord: keyBetween(last, null) })]);
  return id;
}
export const renameList = (id: string, name: string) => applyLocal([upsert('lists', id, { name })]);
export function deleteList(id: string) {
  const inbox = inboxId();
  if (id === inbox) return;
  const ms: Mutation[] = all<Row>('SELECT id FROM tasks WHERE list_id = ? AND deleted_at IS NULL', id).map((t) => upsert('tasks', t.id, { list_id: inbox }));
  ms.push(remove('lists', id));
  applyLocal(ms);
}

// ── notes & blocks ────────────────────────────────────────────────────────
export function createNote(opts: { title?: string; folderId?: string | null; text?: string } = {}): string {
  const id = uuidv7();
  applyLocal([
    upsert('notes', id, { kind: 'note', title: opts.title ?? '', folder_id: opts.folderId ?? null }),
    upsert('blocks', uuidv7(), { note_id: id, parent_id: null, ord: keyBetween(null, null), type: 'paragraph', content: { text: opts.text ?? '' } }),
  ]);
  return id;
}
export const updateNote = (id: string, fields: Record<string, unknown>) => applyLocal([upsert('notes', id, fields)]);
export function deleteNote(id: string) {
  applyLocal([remove('notes', id), ...all<Row>('SELECT id FROM blocks WHERE note_id = ? AND deleted_at IS NULL', id).map((b) => remove('blocks', b.id))]);
}
export function createFolder(name: string, parentId: string | null = null): string {
  const id = uuidv7();
  const last = lastOrd('SELECT max(ord) AS ord FROM folders WHERE deleted_at IS NULL');
  applyLocal([upsert('folders', id, { name: name.trim(), parent_id: parentId, ord: keyBetween(last, null) })]);
  return id;
}

/** Captures text with an optional parsed date into the Inbox. */
export function captureTask(title: string, due: { date: string; time: string | null; at: Date | null } | null, opts: { listId?: string; priority?: number } = {}): string {
  return createTask({
    title, listId: opts.listId, priority: opts.priority ?? 0,
    dueDate: due?.date ?? null, dueTime: due?.time ?? null, remindAt: due?.time ? due.at : null,
  });
}

export const nowStamp = nowIso;
