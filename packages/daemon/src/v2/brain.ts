// Notes, tasks, reminders, calendar and search on the v2 schema (the "second brain" service).
// All writes go through the DataRepo so phones receive them on their next pull.
import type { DatabaseSync } from 'node:sqlite';
import {
  blocksToMarkdown, blocksToText, keyBetween, markdownToBlocks, parseWhen, toggleTask as toggleTaskOps, uuidv7, ymd,
  type Block, type ReminderRow, type TaskRow,
} from '@talos/core';
import type { DataRepo } from './repo.ts';

type Row = Record<string, any>;
export const INBOX_LIST_ID = 'list_inbox';
const json = (v: any, d: any) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };

export type TaskView = 'today' | 'overdue' | 'upcoming' | 'open' | 'done' | 'all' | 'inbox';

export class HttpishError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }

export class BrainV2 {
  readonly db: DatabaseSync;
  readonly repo: DataRepo;
  private defaultTime: () => string;

  constructor(repo: DataRepo, opts: { defaultTime?: () => string } = {}) {
    this.repo = repo; this.db = repo.db;
    this.defaultTime = opts.defaultTime ?? (() => '09:00');
  }

  private all(sql: string, ...p: any[]) { return this.db.prepare(sql).all(...p) as Row[]; }
  private one(sql: string, ...p: any[]) { return this.db.prepare(sql).get(...p) as Row | undefined; }

  // ── lists ────────────────────────────────────────────────────────────────
  ensureInbox(): Row {
    return this.repo.get('lists', INBOX_LIST_ID) ?? this.repo.insert('lists', { id: INBOX_LIST_ID, name: 'Inbox', icon: 'inbox', ord: 'V', system_key: 'inbox' });
  }
  lists(): Row[] {
    return this.all(`SELECT l.*, (SELECT count(*) FROM tasks t WHERE t.list_id = l.id AND t.deleted_at IS NULL AND t.status != 'done') AS open_tasks
      FROM lists l WHERE l.deleted_at IS NULL ORDER BY l.ord`);
  }

  // ── notes ────────────────────────────────────────────────────────────────
  private blocksOf(noteId: string): Block[] {
    return this.all('SELECT * FROM blocks WHERE note_id = ? AND deleted_at IS NULL ORDER BY ord', noteId).map((b) => ({
      id: b.id, parentId: b.parent_id, ord: b.ord, type: b.type, content: json(b.content, {}), refType: b.ref_type, refId: b.ref_id,
    }));
  }
  private taskResolver = (id: string) => {
    const t = this.one('SELECT title, status FROM tasks WHERE id = ?', id);
    return t ? { title: t.title, done: t.status === 'done' } : null;
  };
  noteMarkdown(noteId: string): string { return blocksToMarkdown(this.blocksOf(noteId), this.taskResolver); }

  listNotes(opts: { folderId?: string | null; q?: string; archived?: boolean; limit?: number } = {}): Row[] {
    const where = ['n.deleted_at IS NULL', opts.archived ? 'n.archived = 1' : 'n.archived = 0'];
    const vals: any[] = [];
    if (opts.folderId !== undefined) { where.push(opts.folderId === null ? 'n.folder_id IS NULL' : 'n.folder_id = ?'); if (opts.folderId !== null) vals.push(opts.folderId); }
    if (opts.q?.trim()) {
      where.push(`n.id IN (SELECT entity_id FROM search_fts WHERE entity_type = 'note' AND search_fts MATCH ?)`);
      vals.push(ftsQuery(opts.q));
    }
    return this.all(`SELECT n.id, n.kind, n.title, n.icon, n.cover, n.folder_id, n.pinned, n.archived, n.created_at, n.updated_at,
        (SELECT substr(body, 1, 160) FROM search_fts f WHERE f.entity_type = 'note' AND f.entity_id = n.id) AS preview
      FROM notes n WHERE ${where.join(' AND ')} ORDER BY n.pinned DESC, n.updated_at DESC LIMIT ?`, ...vals, opts.limit ?? 500);
  }
  getNote(id: string): (Row & { blocks: Block[]; markdown: string }) | null {
    const n = this.repo.get('notes', id);
    if (!n) return null;
    return { ...n, blocks: this.blocksOf(id), markdown: n.kind === 'drawing' ? '' : this.noteMarkdown(id) };
  }
  /** For brain.* nodes and AI context: the note as Markdown. */
  findNoteByTitle(title: string): { id: string; title: string; body: string } | null {
    const n = this.one(`SELECT id, title, kind, drawing FROM notes WHERE lower(title) = lower(?) AND archived = 0 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`, title.trim());
    if (!n) return null;
    return { id: n.id, title: n.title, body: n.kind === 'drawing' ? n.drawing ?? '' : this.noteMarkdown(n.id) };
  }

  /** Creates a note from Markdown. Checklist lines become real tasks (in `listId`, default Inbox) shown as task blocks. */
  createNote(n: { title?: string; markdown?: string; folderId?: string | null; icon?: string | null; kind?: 'note' | 'drawing'; drawing?: string; listId?: string }): Row & { blocks: Block[]; markdown: string } {
    const id = uuidv7();
    const md = n.markdown ?? '';
    const title = n.title?.trim() || md.match(/^#\s+(.+)$/m)?.[1]?.trim() || md.split('\n').find((l) => l.trim())?.replace(/^[#>\-*\s[\]x]+/, '').slice(0, 80) || 'Sem título';
    this.repo.tx(() => {
      this.repo.upsert('notes', id, { kind: n.kind ?? 'note', title, icon: n.icon ?? null, folder_id: n.folderId ?? null, drawing: n.drawing ?? null, created_at: new Date().toISOString() });
      if (md && n.kind !== 'drawing') this.insertBlocks(id, md, null, title, n.listId);
    });
    return this.getNote(id)!;
  }
  /** Appends Markdown at the end of a note (used by agents/MCP "append to note"). */
  appendMarkdown(noteId: string, md: string) {
    if (!this.repo.get('notes', noteId)) throw new HttpishError(404, 'Nota não encontrada');
    const last = this.one('SELECT max(ord) AS m FROM blocks WHERE note_id = ? AND parent_id IS NULL AND deleted_at IS NULL', noteId)?.m ?? null;
    this.repo.tx(() => { this.insertBlocks(noteId, md, last); this.repo.upsert('notes', noteId, {}); });
    return this.getNote(noteId)!;
  }
  private insertBlocks(noteId: string, md: string, after: string | null, title?: string, listId?: string) {
    const { blocks, tasks } = markdownToBlocks(md, { title });
    // Re-key top-level blocks after `after`.
    const top = blocks.filter((b) => !b.parentId);
    let prev = after;
    for (const b of top) { b.ord = keyBetween(prev, null); prev = b.ord; }
    const inbox = listId ?? this.ensureInbox().id;
    for (const ref of tasks) {
      const b = blocks.find((x) => x.id === ref.blockId)!;
      const parentBlock = b.parentId ? blocks.find((x) => x.id === b.parentId) : null;
      const taskId = uuidv7();
      const lastOrd = this.one('SELECT max(ord) AS m FROM tasks WHERE list_id = ? AND parent_id IS NULL', inbox)?.m ?? null;
      this.repo.upsert('tasks', taskId, {
        list_id: inbox, parent_id: parentBlock?.refType === 'task' ? parentBlock.refId : null, note_id: noteId, title: ref.text || 'Tarefa',
        status: ref.done ? 'done' : 'todo', completed_at: ref.done ? new Date().toISOString() : null, ord: keyBetween(lastOrd, null),
        created_at: new Date().toISOString(),
      });
      b.refId = taskId;
    }
    for (const b of blocks) {
      this.repo.upsert('blocks', b.id, { note_id: noteId, parent_id: b.parentId, ord: b.ord, type: b.type, content: JSON.stringify(b.content), ref_type: b.refType ?? null, ref_id: b.refId ?? null, created_at: new Date().toISOString() });
    }
  }
  deleteNote(id: string) {
    this.repo.tx(() => {
      for (const b of this.all('SELECT id FROM blocks WHERE note_id = ? AND deleted_at IS NULL', id)) this.repo.remove('blocks', b.id);
      this.repo.remove('notes', id);
    });
  }
  /** Today's daily note (folder "Diário"), created on demand. */
  daily(date = new Date()): Row & { blocks: Block[]; markdown: string } {
    const title = ymd(date);
    const folder = this.one(`SELECT id FROM folders WHERE name = 'Diário' AND parent_id IS NULL AND deleted_at IS NULL`)?.id
      ?? this.repo.insert('folders', { id: uuidv7(), name: 'Diário', icon: 'calendar', ord: 'V', parent_id: null }).id;
    const n = this.one('SELECT id FROM notes WHERE title = ? AND folder_id = ? AND deleted_at IS NULL', title, folder);
    return n ? this.getNote(n.id)! : this.createNote({ title, folderId: folder });
  }

  // ── tasks ────────────────────────────────────────────────────────────────
  listTasks(view: TaskView = 'open', opts: { listId?: string; date?: Date } = {}): Row[] {
    const today = ymd(opts.date ?? new Date());
    const where = ['t.deleted_at IS NULL'];
    const vals: any[] = [];
    if (opts.listId) { where.push('t.list_id = ?'); vals.push(opts.listId); }
    switch (view) {
      case 'today': where.push(`t.status != 'done' AND (t.due_date <= ? OR t.id IN (SELECT target_id FROM reminders WHERE target_type = 'task' AND status = 'pending' AND deleted_at IS NULL AND date(remind_at, 'localtime') <= ?))`); vals.push(today, today); break;
      case 'overdue': where.push(`t.status != 'done' AND t.due_date < ?`); vals.push(today); break;
      case 'upcoming': where.push(`t.status != 'done' AND t.due_date > ?`); vals.push(today); break;
      case 'open': where.push(`t.status != 'done'`); break;
      case 'done': where.push(`t.status = 'done'`); break;
      case 'inbox': where.push(`t.list_id = ? AND t.status != 'done'`); vals.push(INBOX_LIST_ID); break;
    }
    return this.all(`SELECT t.*, l.name AS list_name,
        (SELECT min(remind_at) FROM reminders r WHERE r.target_type = 'task' AND r.target_id = t.id AND r.status = 'pending' AND r.deleted_at IS NULL) AS remind_at
      FROM tasks t LEFT JOIN lists l ON l.id = t.list_id WHERE ${where.join(' AND ')}
      ORDER BY ${view === 'done' ? 't.completed_at DESC' : 'COALESCE(t.due_date, \'9999\'), l.ord, t.ord'} LIMIT 1000`, ...vals);
  }
  getTask(id: string) { return this.repo.get('tasks', id); }

  /** Quick add: `when` (natural language, e.g. "amanhã 9h") creates a reminder and sets the due date. */
  createTask(t: { title: string; listId?: string | null; parentId?: string | null; noteId?: string | null; due?: string | null; when?: string | null; priority?: number; rrule?: string | null; isHabit?: boolean }) {
    const title = t.title.trim();
    if (!title) throw new HttpishError(400, 'Título obrigatório');
    const listId = t.listId ?? this.ensureInbox().id;
    if (!this.repo.get('lists', listId)) throw new HttpishError(404, 'Lista não encontrada');
    const at = t.when ? parseWhen(t.when, new Date(), this.defaultTime()) : null;
    if (t.when && !at) throw new HttpishError(400, `Não entendi a data "${t.when}"`);
    const id = uuidv7();
    const last = this.one('SELECT max(ord) AS m FROM tasks WHERE list_id = ? AND parent_id IS ?', listId, t.parentId ?? null)?.m ?? null;
    this.repo.tx(() => {
      this.repo.upsert('tasks', id, {
        list_id: listId, parent_id: t.parentId ?? null, note_id: t.noteId ?? null, title, priority: t.priority ?? 0,
        due_date: t.due ?? (at ? ymd(at) : null), rrule: t.rrule ?? null, is_habit: t.isHabit ? 1 : 0, ord: keyBetween(last, null),
        created_at: new Date().toISOString(),
      });
      if (at) this.repo.upsert('reminders', uuidv7(), { target_type: 'task', target_id: id, title, remind_at: at.toISOString(), status: 'pending', created_at: new Date().toISOString() });
    });
    return this.getTask(id)!;
  }
  toggleTask(id: string, done?: boolean, now = new Date()) {
    const t = this.repo.get('tasks', id) as TaskRow | null;
    if (!t) throw new HttpishError(404, 'Tarefa não encontrada');
    const target = done ?? t.status !== 'done';
    const reminders = this.all(`SELECT * FROM reminders WHERE target_type = 'task' AND target_id = ? AND deleted_at IS NULL`, id) as ReminderRow[];
    const next = this.one('SELECT min(ord) AS m FROM tasks WHERE list_id = ? AND parent_id IS ? AND ord > ? AND deleted_at IS NULL', t.list_id, t.parent_id, t.ord)?.m ?? null;
    this.repo.applyLocal(toggleTaskOps(t, target, { now, reminders, nextSiblingOrd: next }));
    return this.getTask(id)!;
  }

  // ── reminders ────────────────────────────────────────────────────────────
  createReminder(r: { title: string; when?: string; remindAt?: string; rrule?: string | null; body?: string; targetType?: string | null; targetId?: string | null }) {
    const at = r.remindAt ? new Date(r.remindAt) : r.when ? parseWhen(r.when, new Date(), this.defaultTime()) : null;
    if (!at || isNaN(at.getTime())) throw new HttpishError(400, `Não entendi a data "${r.when ?? r.remindAt ?? ''}"`);
    return this.repo.insert('reminders', {
      id: uuidv7(), title: r.title, body: r.body ?? '', remind_at: at.toISOString(), rrule: r.rrule ?? null, status: 'pending',
      target_type: r.targetType ?? null, target_id: r.targetId ?? null, created_at: new Date().toISOString(),
    });
  }
  listReminders(status: 'active' | 'all' = 'active'): Row[] {
    return this.all(`SELECT * FROM reminders WHERE deleted_at IS NULL ${status === 'active' ? `AND status = 'pending'` : ''} ORDER BY remind_at LIMIT 500`);
  }
  dueReminders(at: Date): Row[] {
    return this.all(`SELECT * FROM reminders WHERE deleted_at IS NULL AND status = 'pending' AND remind_at <= ? AND (snoozed_until IS NULL OR snoozed_until <= ?) ORDER BY remind_at`, at.toISOString(), at.toISOString());
  }
  snoozeReminder(id: string, minutes: number) {
    const r = this.repo.get('reminders', id);
    if (!r) throw new HttpishError(404, 'Lembrete não encontrado');
    const at = new Date(Date.now() + minutes * 60_000).toISOString();
    return this.repo.upsert('reminders', id, { remind_at: at, status: 'pending', snoozed_until: null });
  }
  completeReminder(id: string) {
    const r = this.repo.get('reminders', id);
    if (!r) throw new HttpishError(404, 'Lembrete não encontrado');
    if (r.target_type === 'task' && r.target_id) { this.toggleTask(r.target_id, true); return this.repo.get('reminders', id); }
    return this.repo.upsert('reminders', id, { status: 'done' });
  }

  // ── calendar ─────────────────────────────────────────────────────────────
  events(from: string, to: string): Row[] {
    return this.all(`SELECT e.*, c.color AS calendar_color, c.name AS calendar_name FROM events e JOIN calendars c ON c.id = e.calendar_id
      WHERE e.deleted_at IS NULL AND c.deleted_at IS NULL AND c.enabled = 1 AND e.start_at < ? AND e.end_at > ? ORDER BY e.start_at`, to, from);
  }

  /** Everything for the Today screen in one call. */
  today(date = new Date()) {
    const start = new Date(date); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    const tasks = this.listTasks('today', { date });
    const doneToday = this.all(`SELECT t.*, l.name AS list_name FROM tasks t LEFT JOIN lists l ON l.id = t.list_id WHERE t.deleted_at IS NULL AND t.status = 'done' AND t.completed_at >= ? AND t.completed_at < ? ORDER BY t.completed_at`, start.toISOString(), end.toISOString());
    const events = this.events(start.toISOString(), end.toISOString());
    const reminders = this.all(`SELECT * FROM reminders WHERE deleted_at IS NULL AND remind_at >= ? AND remind_at < ? ORDER BY remind_at`, start.toISOString(), end.toISOString());
    const habits = this.all(`SELECT t.*, (SELECT count(*) FROM habit_logs h WHERE h.task_id = t.id AND h.deleted_at IS NULL) AS done_count FROM tasks t WHERE t.is_habit = 1 AND t.deleted_at IS NULL AND t.status != 'done'`);
    const overdue = tasks.filter((t) => t.due_date && t.due_date < ymd(date)).length;
    return { date: ymd(date), tasks, doneToday, events, reminders, habits, summary: { tasks: tasks.length, overdue, events: events.length, habits: habits.length } };
  }

  // ── search ───────────────────────────────────────────────────────────────
  search(q: string, limit = 50): Row[] {
    if (!q.trim()) return [];
    return this.all(`SELECT entity_type, entity_id, title, snippet(search_fts, 3, '«', '»', '…', 12) AS snippet FROM search_fts WHERE search_fts MATCH ? ORDER BY rank LIMIT ?`, ftsQuery(q), limit);
  }

  /** Keeps the FTS index in sync; called for every `data.changed` event. */
  reindex(table: string, ids: string[]) {
    const del = this.db.prepare('DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?');
    const ins = this.db.prepare('INSERT INTO search_fts (entity_type, entity_id, title, body) VALUES (?, ?, ?, ?)');
    const notes = new Set<string>(), tasks = new Set<string>(), events = new Set<string>();
    if (table === 'notes') ids.forEach((i) => notes.add(i));
    if (table === 'blocks') for (const id of ids) { const b = this.one('SELECT note_id FROM blocks WHERE id = ?', id); if (b) notes.add(b.note_id); }
    if (table === 'tasks') ids.forEach((i) => tasks.add(i));
    if (table === 'events') ids.forEach((i) => events.add(i));
    for (const id of notes) {
      del.run('note', id);
      const n = this.one('SELECT title, kind, deleted_at FROM notes WHERE id = ?', id);
      if (n && !n.deleted_at) ins.run('note', id, n.title, n.kind === 'drawing' ? '' : blocksToText(this.blocksOf(id)));
    }
    for (const id of tasks) {
      del.run('task', id);
      const t = this.one('SELECT title, description, deleted_at FROM tasks WHERE id = ?', id);
      if (t && !t.deleted_at) ins.run('task', id, t.title, t.description ?? '');
    }
    for (const id of events) {
      del.run('event', id);
      const e = this.one('SELECT title, description, location, deleted_at FROM events WHERE id = ?', id);
      if (e && !e.deleted_at) ins.run('event', id, e.title, [e.description, e.location].filter(Boolean).join('\n'));
    }
  }
}

/** User text → safe FTS5 query (prefix match on each word). */
export function ftsQuery(q: string): string {
  return q.trim().split(/\s+/).filter(Boolean).map((w) => `"${w.replace(/"/g, '""')}"*`).join(' ');
}
