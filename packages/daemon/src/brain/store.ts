// Persistence for notes, tasks (derived from note markdown), reminders and attachments.
import type { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync, copyFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { newId, now } from '../store.ts';
import { ATTACHMENTS_DIR } from '../paths.ts';
import { deriveTitle, extractLinks, extractTags, extractTaskBlock, insertTaskBlock, parseTasks, setTaskReminder, toggleTask, type ParsedTask } from './markdown.ts';
import { ymd } from './dates.ts';

export type NoteKind = 'note' | 'drawing';

export interface Note {
  id: string; kind: NoteKind; title: string; body: string; folder: string; tags: string[];
  pinned: boolean; archived: boolean; createdAt: string; updatedAt: string;
}
export type NoteSummary = Omit<Note, 'body'> & { preview: string; openTasks: number };

export interface TaskItem {
  id: string; noteId: string; noteTitle: string; parentId: string | null; depth: number; ord: number; line: number;
  text: string; done: boolean; due: string | null; remindAt: string | null; priority: number; repeat: string | null; doneAt: string | null;
  doneTime: string | null; // ISO instant it was checked (kept in the DB only; the note keeps ✅ YYYY-MM-DD)
}

/** A task group ("agrupador") is the note the checklist lives in. */
export interface TaskGroup { id: string; title: string; folder: string; pinned: boolean; openTasks: number }

/** Folder where groups created from the Tasks screen go. */
export const TASK_GROUPS_FOLDER = 'Tarefas';

export type ReminderStatus = 'pending' | 'fired' | 'done';
export interface Reminder {
  id: string; taskId: string | null; noteId: string | null; title: string; body: string;
  remindAt: string; repeat: string | null; status: ReminderStatus; firedAt: string | null;
  createdAt: string; updatedAt: string;
}

export interface Attachment {
  id: string; noteId: string; filename: string; mime: string; size: number; path: string; createdAt: string;
}

const p = (v: unknown) => (v === null || v === undefined ? null : JSON.parse(String(v)));

function rowToNote(r: any): Note {
  return {
    id: r.id, kind: r.kind, title: r.title, body: r.body, folder: r.folder, tags: p(r.tags) ?? [],
    pinned: !!r.pinned, archived: !!r.archived, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function rowToTask(r: any): TaskItem {
  return {
    id: r.id, noteId: r.note_id, noteTitle: r.note_title ?? '', parentId: r.parent_id, depth: r.depth, ord: r.ord, line: r.line,
    text: r.text, done: !!r.done, due: r.due, remindAt: r.remind_at, priority: r.priority, repeat: r.repeat, doneAt: r.done_at, doneTime: r.done_time ?? null,
  };
}
function rowToReminder(r: any): Reminder {
  return {
    id: r.id, taskId: r.task_id, noteId: r.note_id, title: r.title, body: r.body, remindAt: r.remind_at,
    repeat: r.repeat, status: r.status, firedAt: r.fired_at, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function rowToAttachment(r: any): Attachment {
  return { id: r.id, noteId: r.note_id, filename: r.filename, mime: r.mime, size: r.size, path: r.path, createdAt: r.created_at };
}

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const mimeOf = (name: string) => MIME[extname(name).toLowerCase()] ?? 'application/octet-stream';

/** Text used for search: markdown body, or the text elements of an Excalidraw scene. */
function searchableBody(n: Pick<Note, 'kind' | 'body'>): string {
  if (n.kind !== 'drawing') return n.body;
  try { return (JSON.parse(n.body || '{}').elements ?? []).map((e: any) => e.text ?? '').filter(Boolean).join('\n'); } catch { return ''; }
}

function ftsQuery(q: string): string {
  const terms = q.normalize('NFKC').split(/\s+/).map((t) => t.replace(/["*^():]/g, '')).filter(Boolean);
  return terms.map((t) => `"${t}"*`).join(' ');
}

export interface BrainOptions { defaultTime?: () => string }

export class BrainStore {
  readonly db: DatabaseSync;
  private defaultTime: () => string;
  constructor(db: DatabaseSync, opts: BrainOptions = {}) { this.db = db; this.defaultTime = opts.defaultTime ?? (() => '09:00'); }

  // ---------- notes ----------
  listNotes(o: { folder?: string; kind?: NoteKind; archived?: boolean; tag?: string; limit?: number } = {}): NoteSummary[] {
    const where: string[] = ['archived = ?'];
    const args: any[] = [o.archived ? 1 : 0];
    if (o.folder !== undefined) { where.push('folder = ?'); args.push(o.folder); }
    if (o.kind) { where.push('kind = ?'); args.push(o.kind); }
    if (o.tag) { where.push('EXISTS (SELECT 1 FROM json_each(notes.tags) WHERE value = ?)'); args.push(o.tag); }
    args.push(o.limit ?? 1000);
    const rows = this.db.prepare(`
      SELECT notes.*, (SELECT COUNT(*) FROM tasks WHERE tasks.note_id = notes.id AND done = 0) AS open_tasks
      FROM notes WHERE ${where.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT ?`).all(...args);
    return rows.map((r: any) => {
      const n = rowToNote(r);
      const { body, ...rest } = n;
      return { ...rest, preview: preview(n), openTasks: r.open_tasks };
    });
  }

  getNote(id: string): Note | null {
    const r = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
    return r ? rowToNote(r) : null;
  }

  findNoteByTitle(title: string): Note | null {
    const r = this.db.prepare('SELECT * FROM notes WHERE lower(title) = lower(?) AND archived = 0 ORDER BY updated_at DESC LIMIT 1').get(title.trim());
    return r ? rowToNote(r) : null;
  }

  createNote(n: { title?: string; body?: string; kind?: NoteKind; folder?: string; tags?: string[]; pinned?: boolean }): Note {
    const id = newId('note');
    const t = now();
    const kind = n.kind ?? 'note';
    this.db.prepare('INSERT INTO notes (id, kind, title, body, folder, tags, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, n.title ?? '', '', n.folder ?? '', JSON.stringify(n.tags ?? []), n.pinned ? 1 : 0, t, t);
    return this.updateNote(id, { body: n.body ?? '', title: n.title });
  }

  /** Saves a note and re-derives its tasks, reminders, tags and search index. Returns the normalized note. */
  updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body' | 'folder' | 'tags' | 'pinned' | 'archived'>>): Note {
    const cur = this.getNote(id);
    if (!cur) throw new Error('Nota não encontrada');
    const next: Note = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Note;
    let parsed: ParsedTask[] = [];
    if (next.kind === 'note') {
      const r = parseTasks(next.body, { defaultTime: this.defaultTime() });
      next.body = r.body;
      parsed = r.tasks;
      if (patch.tags === undefined) next.tags = extractTags(next.body);
    }
    if (!next.title?.trim()) next.title = next.kind === 'drawing' ? 'Desenho sem título' : deriveTitle(next.body);
    next.updatedAt = now();
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE notes SET title = ?, body = ?, folder = ?, tags = ?, pinned = ?, archived = ?, updated_at = ? WHERE id = ?')
        .run(next.title, next.body, next.folder, JSON.stringify(next.tags), next.pinned ? 1 : 0, next.archived ? 1 : 0, next.updatedAt, id);
      this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(id);
      if (!next.archived) this.db.prepare('INSERT INTO notes_fts (note_id, title, body) VALUES (?, ?, ?)').run(id, next.title, searchableBody(next));
      if (next.kind === 'note') this.syncTasks(id, next.title, parsed);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return next;
  }

  deleteNote(id: string) {
    this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(id);
    this.db.prepare("DELETE FROM reminders WHERE note_id = ? AND task_id IS NOT NULL").run(id);
    this.db.prepare("UPDATE reminders SET note_id = NULL WHERE note_id = ?").run(id);
    this.db.prepare('DELETE FROM notes WHERE id = ?').run(id); // tasks + attachments cascade
    rmSync(join(ATTACHMENTS_DIR, id), { recursive: true, force: true });
  }

  appendToNote(id: string, text: string): Note {
    const n = this.getNote(id);
    if (!n) throw new Error('Nota não encontrada');
    const sep = !n.body || n.body.endsWith('\n') ? '' : '\n';
    return this.updateNote(id, { body: n.body + sep + text });
  }

  /** The "Inbox" note used by quick capture (created on demand). */
  inbox(): Note {
    return this.findNoteByTitle('Inbox') ?? this.createNote({ title: 'Inbox', body: '# Inbox\n\n', pinned: true });
  }

  /** Today's daily note, `Diário/YYYY-MM-DD`. */
  daily(date = new Date()): Note {
    const title = ymd(date);
    return this.findNoteByTitle(title) ?? this.createNote({ title, folder: 'Diário', body: `# ${title}\n\n` });
  }

  searchNotes(q: string, limit = 30): (NoteSummary & { snippet: string })[] {
    const fq = ftsQuery(q);
    if (!fq) return [];
    const rows = this.db.prepare(`
      SELECT n.*, snippet(notes_fts, 2, '«', '»', '…', 12) AS snip,
        (SELECT COUNT(*) FROM tasks WHERE tasks.note_id = n.id AND done = 0) AS open_tasks
      FROM notes_fts JOIN notes n ON n.id = notes_fts.note_id
      WHERE notes_fts MATCH ? ORDER BY bm25(notes_fts, 0, 5, 1) LIMIT ?`).all(fq, limit);
    return rows.map((r: any) => {
      const n = rowToNote(r);
      const { body, ...rest } = n;
      return { ...rest, preview: preview(n), openTasks: r.open_tasks, snippet: r.snip ?? '' };
    });
  }

  /** Notes that link to this one with [[Title]]. */
  backlinks(id: string): NoteSummary[] {
    const n = this.getNote(id);
    if (!n) return [];
    const rows = this.db.prepare("SELECT * FROM notes WHERE id != ? AND archived = 0 AND body LIKE ? ORDER BY updated_at DESC")
      .all(id, `%[[${n.title}%`);
    return rows.map(rowToNote).filter((o) => extractLinks(o.body).some((l) => l.toLowerCase() === n.title.toLowerCase()))
      .map((o) => { const { body, ...rest } = o; return { ...rest, preview: preview(o), openTasks: 0 }; });
  }

  folders(): string[] {
    return this.db.prepare("SELECT DISTINCT folder FROM notes WHERE archived = 0 AND folder != '' ORDER BY folder").all().map((r: any) => r.folder);
  }

  tags(): { tag: string; count: number }[] {
    return this.db.prepare("SELECT value AS tag, COUNT(*) AS count FROM notes, json_each(notes.tags) WHERE archived = 0 GROUP BY value ORDER BY count DESC")
      .all().map((r: any) => ({ tag: r.tag, count: r.count }));
  }

  // ---------- tasks ----------
  private syncTasks(noteId: string, noteTitle: string, parsed: ParsedTask[]) {
    const ids = new Set(parsed.map((t) => t.id));
    const existing = this.db.prepare('SELECT id FROM tasks WHERE note_id = ?').all(noteId).map((r: any) => r.id as string);
    for (const old of existing) if (!ids.has(old)) {
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(old);
      this.db.prepare('DELETE FROM reminders WHERE task_id = ?').run(old);
    }
    // done_time: set when a task becomes done (only if its ✅ date is today — an old completion has no
    // known time), kept while it stays done, cleared when reopened.
    const up = this.db.prepare(`INSERT INTO tasks (id, note_id, parent_id, depth, ord, line, text, done, due, remind_at, priority, repeat, done_at, done_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET note_id = excluded.note_id, parent_id = excluded.parent_id, depth = excluded.depth, ord = excluded.ord,
        line = excluded.line, text = excluded.text, done = excluded.done, due = excluded.due, remind_at = excluded.remind_at,
        priority = excluded.priority, repeat = excluded.repeat, done_at = excluded.done_at,
        done_time = CASE WHEN excluded.done = 0 THEN NULL WHEN tasks.done = 1 THEN tasks.done_time ELSE excluded.done_time END`);
    const t = now();
    const today = ymd(new Date());
    for (const k of parsed) {
      const doneTime = k.done && (k.doneAt === null || k.doneAt === today) ? t : null;
      up.run(k.id, noteId, k.parentId, k.depth, k.ord, k.line, k.text, k.done ? 1 : 0, k.due, k.remindAt, k.priority, k.repeat, k.doneAt, doneTime);
      const rid = `rem_${k.id}`;
      const cur = this.db.prepare('SELECT * FROM reminders WHERE id = ?').get(rid) as any;
      if (!k.remindAt) { if (cur) this.db.prepare('DELETE FROM reminders WHERE id = ?').run(rid); continue; }
      const title = k.text || noteTitle;
      if (!cur) {
        this.db.prepare(`INSERT INTO reminders (id, task_id, note_id, title, body, remind_at, repeat, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`).run(rid, k.id, noteId, title, noteTitle, k.remindAt, k.done ? 'done' : 'pending', t, t);
      } else {
        // A changed time re-arms the reminder; completing the task silences it.
        const status = k.done ? 'done' : cur.remind_at !== k.remindAt ? 'pending' : cur.status === 'done' ? (k.remindAt > t ? 'pending' : 'fired') : cur.status;
        this.db.prepare('UPDATE reminders SET title = ?, body = ?, note_id = ?, remind_at = ?, status = ?, updated_at = ? WHERE id = ?')
          .run(title, noteTitle, noteId, k.remindAt, status, t, rid);
      }
    }
  }

  getTask(id: string): TaskItem | null {
    const r = this.db.prepare('SELECT tasks.*, notes.title AS note_title FROM tasks JOIN notes ON notes.id = tasks.note_id WHERE tasks.id = ?').get(id);
    return r ? rowToTask(r) : null;
  }

  /**
   * view: today (due/reminder today or overdue), overdue, upcoming, open, done, all.
   * Ancestors of matching tasks are included so the hierarchy can be rendered.
   */
  listTasks(view: 'today' | 'overdue' | 'upcoming' | 'open' | 'done' | 'all' = 'open', noteId?: string, ref = new Date()): TaskItem[] {
    const today = ymd(ref);
    const endOfToday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 1).toISOString();
    const nowIso = ref.toISOString();
    const cond: Record<string, string> = {
      today: `done = 0 AND ((due IS NOT NULL AND due <= '${today}') OR (remind_at IS NOT NULL AND remind_at < '${endOfToday}'))`,
      overdue: `done = 0 AND ((due IS NOT NULL AND due < '${today}') OR (remind_at IS NOT NULL AND remind_at < '${nowIso}'))`,
      upcoming: `done = 0 AND ((due IS NOT NULL AND due > '${today}') OR (remind_at IS NOT NULL AND remind_at >= '${endOfToday}'))`,
      open: 'done = 0',
      done: 'done = 1',
      all: '1 = 1',
    };
    const args: any[] = [];
    let where = `notes.archived = 0 AND (${cond[view] ?? cond.open})`;
    if (noteId) { where += ' AND tasks.note_id = ?'; args.push(noteId); }
    const rows = this.db.prepare(`SELECT tasks.*, notes.title AS note_title FROM tasks JOIN notes ON notes.id = tasks.note_id
      WHERE ${where} ORDER BY ${view === 'done' ? 'tasks.done_at DESC, tasks.done_time DESC, ' : ''}notes.pinned DESC, notes.created_at, notes.id, tasks.ord`).all(...args).map(rowToTask);
    if (view === 'all' || view === 'open' || noteId) return rows;
    // Pull in ancestors (marked by being present) so sub-items keep their context.
    const have = new Map(rows.map((t) => [t.id, t]));
    for (const t of rows) {
      let pid = t.parentId;
      while (pid && !have.has(pid)) { const par = this.getTask(pid); if (!par) break; have.set(pid, par); pid = par.parentId; }
    }
    return [...have.values()].sort((a, b) => a.noteId === b.noteId ? a.ord - b.ord : rows.findIndex((r) => r.noteId === a.noteId) - rows.findIndex((r) => r.noteId === b.noteId));
  }

  toggleTask(id: string, done?: boolean): { task: TaskItem | null; note: Note } {
    const t = this.getTask(id);
    if (!t) throw new Error('Tarefa não encontrada');
    const n = this.getNote(t.noteId)!;
    const r = toggleTask(n.body, id, done);
    const note = this.updateNote(n.id, { body: r.body });
    return { task: this.getTask(id), note };
  }

  setTaskReminder(id: string, when: Date | null): Note {
    const t = this.getTask(id);
    if (!t) throw new Error('Tarefa não encontrada');
    const n = this.getNote(t.noteId)!;
    return this.updateNote(n.id, { body: setTaskReminder(n.body, id, when) });
  }

  /** Notes usable as task groups: Inbox, notes in the Tasks folder and any note that has checklists. */
  taskGroups(): TaskGroup[] {
    this.inbox();
    return this.db.prepare(`
      SELECT notes.id, notes.title, notes.folder, notes.pinned,
        (SELECT COUNT(*) FROM tasks WHERE tasks.note_id = notes.id AND done = 0) AS open_tasks
      FROM notes WHERE archived = 0 AND kind = 'note'
        AND (folder = ? OR lower(title) = 'inbox' OR EXISTS (SELECT 1 FROM tasks WHERE tasks.note_id = notes.id))
      ORDER BY pinned DESC, created_at, id`).all(TASK_GROUPS_FOLDER)
      .map((r: any) => ({ id: r.id, title: r.title, folder: r.folder, pinned: !!r.pinned, openTasks: r.open_tasks }));
  }

  /** The note named `title` (case-insensitive), created in the Tasks folder when missing. */
  taskGroup(title: string): Note {
    const t = title.trim();
    if (!t) return this.inbox();
    if (t.toLowerCase() === 'inbox') return this.inbox();
    const found = this.findNoteByTitle(t);
    if (found && found.kind === 'note') return found;
    return this.createNote({ title: t, folder: TASK_GROUPS_FOLDER, body: `# ${t}\n\n` });
  }

  /**
   * Moves a task (and its sub-items) before `beforeId` — becoming its sibling, possibly in another
   * note — or to the end of note `noteId` / group `group`. The `^id`s are kept, so reminders and
   * completion times follow the task.
   */
  moveTask(id: string, o: { beforeId?: string | null; noteId?: string; group?: string }): { task: TaskItem; notes: string[] } {
    const t = this.getTask(id);
    if (!t) throw new Error('Tarefa não encontrada');
    if (o.beforeId === id) return { task: t, notes: [] };
    const before = o.beforeId ? this.getTask(o.beforeId) : null;
    if (o.beforeId && !before) throw new Error('Tarefa de destino não encontrada');
    const target = before ? this.getNote(before.noteId) : o.noteId ? this.getNote(o.noteId) : o.group !== undefined ? this.taskGroup(o.group) : null;
    if (!target || target.kind !== 'note') throw new Error('Agrupador não encontrado');
    const src = this.getNote(t.noteId)!;
    const cut = extractTaskBlock(src.body, id);
    if (before && cut.ids.includes(before.id)) throw new Error('Não dá para mover uma tarefa para dentro dela mesma');
    if (target.id === src.id) {
      this.updateNote(src.id, { body: insertTaskBlock(cut.body, cut.block, before?.id) });
      return { task: this.getTask(id)!, notes: [src.id] };
    }
    // Target first: its sync re-points the task rows (and their reminders) to the new note, so the
    // source sync no longer sees them and does not delete them.
    this.updateNote(target.id, { body: insertTaskBlock(target.body, cut.block, before?.id) });
    this.updateNote(src.id, { body: cut.body });
    return { task: this.getTask(id)!, notes: [target.id, src.id] };
  }

  /** Adds `- [ ] text` to a note (Inbox by default) or to the group named `group` (created if new). */
  addTask(text: string, o: { noteId?: string; group?: string; when?: Date | null; due?: string } = {}): { task: TaskItem; note: Note } {
    const target = o.noteId ? this.getNote(o.noteId) : o.group ? this.taskGroup(o.group) : this.inbox();
    if (!target) throw new Error('Nota não encontrada');
    let line = `- [ ] ${text.trim()}`;
    if (o.due) line += ` 📅 ${o.due}`;
    const before = new Set(this.db.prepare('SELECT id FROM tasks WHERE note_id = ?').all(target.id).map((r: any) => r.id));
    let note = this.updateNote(target.id, { body: insertTaskBlock(target.body, [line]) });
    const created = this.listTasks('all', target.id).find((k) => !before.has(k.id));
    if (!created) throw new Error('Não foi possível criar a tarefa');
    if (o.when) note = this.setTaskReminder(created.id, o.when);
    return { task: this.getTask(created.id)!, note };
  }

  // ---------- reminders ----------
  createReminder(r: { title: string; body?: string; remindAt: string; repeat?: string | null; noteId?: string | null }): Reminder {
    const id = newId('rem');
    const t = now();
    this.db.prepare(`INSERT INTO reminders (id, task_id, note_id, title, body, remind_at, repeat, status, created_at, updated_at)
      VALUES (?, NULL, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(id, r.noteId ?? null, r.title, r.body ?? '', r.remindAt, r.repeat ?? null, t, t);
    return this.getReminder(id)!;
  }

  getReminder(id: string): Reminder | null {
    const r = this.db.prepare('SELECT * FROM reminders WHERE id = ?').get(id);
    return r ? rowToReminder(r) : null;
  }

  listReminders(o: { status?: ReminderStatus | 'active'; limit?: number } = {}): Reminder[] {
    let where = '1 = 1';
    const args: any[] = [];
    if (o.status === 'active') where = "status IN ('pending', 'fired')";
    else if (o.status) { where = 'status = ?'; args.push(o.status); }
    args.push(o.limit ?? 500);
    return this.db.prepare(`SELECT * FROM reminders WHERE ${where} ORDER BY remind_at LIMIT ?`).all(...args).map(rowToReminder);
  }

  dueReminders(at: Date): Reminder[] {
    return this.db.prepare("SELECT * FROM reminders WHERE status = 'pending' AND remind_at <= ? ORDER BY remind_at").all(at.toISOString()).map(rowToReminder);
  }

  updateReminder(id: string, patch: Partial<Pick<Reminder, 'title' | 'body' | 'remindAt' | 'repeat' | 'status' | 'firedAt'>>): Reminder {
    const cur = this.getReminder(id);
    if (!cur) throw new Error('Lembrete não encontrado');
    const n = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Reminder;
    this.db.prepare('UPDATE reminders SET title = ?, body = ?, remind_at = ?, repeat = ?, status = ?, fired_at = ?, updated_at = ? WHERE id = ?')
      .run(n.title, n.body, n.remindAt, n.repeat, n.status, n.firedAt, now(), id);
    return this.getReminder(id)!;
  }

  /** Snooze: task-linked reminders move the `(@…)` in the note so the file stays the source of truth. */
  snoozeReminder(id: string, until: Date): Reminder {
    const r = this.getReminder(id);
    if (!r) throw new Error('Lembrete não encontrado');
    if (r.taskId && this.getTask(r.taskId)) { this.setTaskReminder(r.taskId, until); return this.getReminder(id)!; }
    return this.updateReminder(id, { remindAt: until.toISOString(), status: 'pending' });
  }

  /** Done: completes the linked task too. */
  completeReminder(id: string): Reminder {
    const r = this.getReminder(id);
    if (!r) throw new Error('Lembrete não encontrado');
    if (r.taskId && this.getTask(r.taskId)) this.toggleTask(r.taskId, true);
    return this.updateReminder(id, { status: 'done' });
  }

  deleteReminder(id: string) {
    const r = this.getReminder(id);
    if (!r) return;
    if (r.taskId && this.getTask(r.taskId)) this.setTaskReminder(r.taskId, null);
    this.db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
  }

  // ---------- attachments ----------
  addAttachment(noteId: string, a: { name?: string; base64?: string; path?: string; replace?: boolean }): Attachment {
    if (!this.getNote(noteId)) throw new Error('Nota não encontrada');
    if (a.replace && a.name) {
      const old = this.db.prepare('SELECT id FROM attachments WHERE note_id = ? AND filename = ?').all(noteId, a.name) as any[];
      for (const o of old) this.deleteAttachment(o.id);
    }
    const dir = join(ATTACHMENTS_DIR, noteId);
    mkdirSync(dir, { recursive: true });
    let name = (a.name || (a.path ? basename(a.path) : `colado-${Date.now()}.png`)).replace(/[/\\]/g, '_');
    let dest = join(dir, name);
    for (let i = 1; existsSync(dest); i++) { const e = extname(name); dest = join(dir, `${basename(name, e)}-${i}${e}`); }
    name = basename(dest);
    if (a.base64) writeFileSync(dest, Buffer.from(a.base64, 'base64'));
    else if (a.path) copyFileSync(a.path, dest);
    else throw new Error('Informe path ou base64');
    const id = newId('att');
    this.db.prepare('INSERT INTO attachments (id, note_id, filename, mime, size, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, noteId, name, mimeOf(name), statSync(dest).size, dest, now());
    return this.getAttachment(id)!;
  }

  getAttachment(id: string): Attachment | null {
    const r = this.db.prepare('SELECT * FROM attachments WHERE id = ?').get(id);
    return r ? rowToAttachment(r) : null;
  }

  listAttachments(noteId: string): Attachment[] {
    return this.db.prepare('SELECT * FROM attachments WHERE note_id = ? ORDER BY created_at').all(noteId).map(rowToAttachment);
  }

  deleteAttachment(id: string) {
    const a = this.getAttachment(id);
    if (!a) return;
    rmSync(a.path, { force: true });
    this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  }
}

function preview(n: Note): string {
  if (n.kind === 'drawing') return searchableBody(n).slice(0, 140);
  return n.body.split('\n').filter((l) => l.trim() && !/^#\s/.test(l))
    .map((l) => l.replace(/\s*\^t-[a-z0-9]+\s*$/, '').replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, '☐ ').replace(/^#+\s*/, ''))
    .join(' · ').slice(0, 140);
}
