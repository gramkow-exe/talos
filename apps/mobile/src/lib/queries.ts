// Read models for the screens (all local SQLite, so everything works offline).
import { all, one, type Row } from './db';

export interface Task extends Row {
  id: string; list_id: string; parent_id: string | null; note_id: string | null; title: string; description: string; status: string;
  priority: number; due_date: string | null; due_time: string | null; rrule: string | null; is_habit: number; completed_at: string | null; ord: string;
}
export interface EventRow extends Row { id: string; calendar_id: string; title: string; start_at: string; end_at: string; all_day: number; location: string | null; meeting_url: string | null; description: string; color?: string | null }

const pad = (n: number) => String(n).padStart(2, '0');
export const ymdOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayYmd = () => ymdOf(new Date());
export function addDaysYmd(ymd: string, n: number) { const [y, m, d] = ymd.split('-').map(Number); return ymdOf(new Date(y, m - 1, d + n)); }
const dayStartIso = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d).toISOString(); };

const TASK_COLS = `t.*, l.name AS list_name, l.color AS list_color,
  (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id AND s.deleted_at IS NULL) AS sub_total,
  (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id AND s.deleted_at IS NULL AND s.status = 'done') AS sub_done,
  (SELECT r.remind_at FROM reminders r WHERE r.target_type = 'task' AND r.target_id = t.id AND r.status = 'pending' AND r.deleted_at IS NULL ORDER BY r.remind_at LIMIT 1) AS remind_at`;
const TASK_FROM = `FROM tasks t LEFT JOIN lists l ON l.id = t.list_id`;
const TASK_ORDER = `ORDER BY t.due_date, (t.due_time IS NULL), t.due_time, t.priority DESC, t.ord`;

export function tasksDue(ymd: string): Task[] {
  return all<Task>(`SELECT ${TASK_COLS} ${TASK_FROM} WHERE t.deleted_at IS NULL AND t.is_habit = 0 AND t.due_date = ?
    AND (t.status = 'todo' OR (t.status = 'done' AND t.completed_at >= ?)) ${TASK_ORDER}`, ymd, dayStartIso(todayYmd()));
}
export function overdueTasks(today: string): Task[] {
  return all<Task>(`SELECT ${TASK_COLS} ${TASK_FROM} WHERE t.deleted_at IS NULL AND t.is_habit = 0 AND t.status = 'todo' AND t.due_date < ? ${TASK_ORDER}`, today);
}
export function habits(ymd: string): (Task & { done_today: number })[] {
  return all<any>(`SELECT ${TASK_COLS},
      (SELECT count(*) FROM habit_logs h WHERE h.task_id = t.id AND h.date = ? AND h.deleted_at IS NULL) AS done_today
    ${TASK_FROM} WHERE t.deleted_at IS NULL AND t.is_habit = 1 AND (t.due_date IS NULL OR t.due_date <= ?)
    AND (t.status = 'todo' OR t.completed_at >= ?) ORDER BY t.due_time, t.ord`, ymd, ymd, dayStartIso(ymd));
}
export function eventsBetween(fromYmd: string, toYmdExclusive: string): EventRow[] {
  const from = dayStartIso(fromYmd), to = dayStartIso(toYmdExclusive);
  return all<EventRow>(`SELECT e.*, c.color AS color FROM events e LEFT JOIN calendars c ON c.id = e.calendar_id
    WHERE e.deleted_at IS NULL AND e.status != 'cancelled' AND (c.enabled IS NULL OR c.enabled = 1)
    AND ((e.all_day = 0 AND e.start_at < ? AND e.end_at > ?) OR (e.all_day = 1 AND substr(e.start_at, 1, 10) < ? AND substr(e.end_at, 1, 10) >= ?))
    ORDER BY e.all_day DESC, e.start_at`, to, from, toYmdExclusive, fromYmd);
}
export function remindersOn(ymd: string): Row[] {
  return all<Row>(`SELECT * FROM reminders WHERE deleted_at IS NULL AND status = 'pending' AND (target_type IS NULL OR target_type != 'task')
    AND remind_at >= ? AND remind_at < ? ORDER BY remind_at`, dayStartIso(ymd), dayStartIso(addDaysYmd(ymd, 1)));
}
export function tasksBetween(fromYmd: string, toYmdExclusive: string): Task[] {
  return all<Task>(`SELECT ${TASK_COLS} ${TASK_FROM} WHERE t.deleted_at IS NULL AND t.is_habit = 0 AND t.status = 'todo'
    AND t.due_date >= ? AND t.due_date < ? ${TASK_ORDER}`, fromYmd, toYmdExclusive);
}
export function taskCountsByDay(fromYmd: string, toYmdExclusive: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of all<Row>(`SELECT due_date, count(*) AS n FROM tasks WHERE deleted_at IS NULL AND status = 'todo' AND due_date >= ? AND due_date < ? GROUP BY due_date`, fromYmd, toYmdExclusive)) out[r.due_date] = r.n;
  for (const e of eventsBetween(fromYmd, toYmdExclusive)) { const k = ymdOf(new Date(e.start_at)); out[k] = (out[k] ?? 0) + 1; }
  return out;
}

export function lists(): Row[] {
  return all<Row>(`SELECT l.*,
      (SELECT count(*) FROM tasks t WHERE t.list_id = l.id AND t.parent_id IS NULL AND t.status = 'todo' AND t.deleted_at IS NULL) AS open_count,
      (SELECT count(*) FROM tasks t WHERE t.list_id = l.id AND t.parent_id IS NULL AND t.status = 'todo' AND t.deleted_at IS NULL AND t.due_date IS NOT NULL AND t.due_date < date('now', 'localtime')) AS overdue_count
    FROM lists l WHERE l.deleted_at IS NULL ORDER BY (l.system_key = 'inbox') DESC, (open_count = 0), l.ord, l.name`);
}
export function listTasks(listId: string, showDone: boolean): Task[] {
  return all<Task>(`SELECT ${TASK_COLS} ${TASK_FROM} WHERE t.deleted_at IS NULL AND t.list_id = ? AND t.parent_id IS NULL
    ${showDone ? '' : `AND t.status = 'todo'`} ORDER BY (t.status = 'done'), t.ord`, listId);
}
export function subtasks(parentId: string): Task[] {
  return all<Task>(`SELECT ${TASK_COLS} ${TASK_FROM} WHERE t.deleted_at IS NULL AND t.parent_id = ? ORDER BY t.ord`, parentId);
}
export function tagsFor(entityType: string, entityId: string): Row[] {
  return all<Row>(`SELECT g.* FROM entity_tags et JOIN tags g ON g.id = et.tag_id WHERE et.entity_type = ? AND et.entity_id = ? AND et.deleted_at IS NULL AND g.deleted_at IS NULL ORDER BY g.name`, entityType, entityId);
}
export const allTags = () => all<Row>('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY name');

export function folders(): Row[] { return all<Row>('SELECT * FROM folders WHERE deleted_at IS NULL ORDER BY ord, name'); }
export function notes(opts: { folderId?: string | null; q?: string; kind?: 'audio' | 'notes'; includeDaily?: boolean } = {}): Row[] {
  const where = [`n.deleted_at IS NULL`, `n.archived = 0`];
  const params: (string | null)[] = [];
  if (opts.kind === 'audio') where.push(`n.kind = 'audio'`);
  else if (opts.kind === 'notes') where.push(`n.kind != 'audio'`);
  if (opts.folderId !== undefined) { if (opts.folderId === null) where.push('n.folder_id IS NULL'); else { where.push('n.folder_id = ?'); params.push(opts.folderId); } }
  // Daily notes stay in their "Diário" folder, out of "Todas as notas" (search still finds them).
  else if (!opts.q && !opts.includeDaily) where.push(`n.folder_id IS NOT (SELECT id FROM folders WHERE name = 'Diário' AND parent_id IS NULL AND deleted_at IS NULL LIMIT 1)`);
  if (opts.q) {
    where.push(`(n.title LIKE ? OR EXISTS (SELECT 1 FROM blocks b WHERE b.note_id = n.id AND b.deleted_at IS NULL AND b.content LIKE ?) OR EXISTS (SELECT 1 FROM attachments a WHERE a.owner_type = 'note' AND a.owner_id = n.id AND a.deleted_at IS NULL AND (a.transcript LIKE ? OR a.summary LIKE ?)))`);
    params.push(...Array(4).fill(`%${opts.q}%`));
  }
  return all<Row>(`SELECT n.*, f.name AS folder_name,
      (SELECT group_concat(json_extract(b.content, '$.text'), ' ') FROM (SELECT content FROM blocks b WHERE b.note_id = n.id AND b.deleted_at IS NULL AND b.parent_id IS NULL ORDER BY b.ord LIMIT 4) b) AS preview,
      a.duration_ms AS audio_ms, a.transcript AS audio_transcript, a.transcript_status AS audio_status,
      a.summary AS audio_summary, a.summary_status AS audio_summary_status, a.upload_status AS audio_upload
    FROM notes n LEFT JOIN folders f ON f.id = n.folder_id
    LEFT JOIN attachments a ON a.id = (SELECT x.id FROM attachments x WHERE x.owner_type = 'note' AND x.owner_id = n.id AND x.kind = 'audio' AND x.deleted_at IS NULL LIMIT 1)
    WHERE ${where.join(' AND ')} ORDER BY n.pinned DESC, n.updated_at DESC LIMIT 300`, ...params);
}
export const note = (id: string) => one<Row>('SELECT * FROM notes WHERE id = ?', id);
export function blocks(noteId: string): Row[] {
  return all<Row>('SELECT * FROM blocks WHERE note_id = ? AND deleted_at IS NULL ORDER BY ord', noteId);
}
/** Audio items the Mac still has to transcribe/summarise (shown as a queue on the Áudios screen). */
export const audioQueue = () => (one<Row>(`SELECT count(*) AS n FROM attachments a JOIN notes n ON n.id = a.owner_id
  WHERE a.kind = 'audio' AND a.owner_type = 'note' AND a.deleted_at IS NULL AND n.deleted_at IS NULL
  AND (a.summary_status IS NULL OR a.summary_status IN ('pending', 'running'))
  AND (a.transcript_status IS NULL OR a.transcript_status IN ('pending', 'running', 'done'))`)?.n as number) ?? 0;
/** Where an audio item is in the Mac's pipeline (upload → transcript → summary). Null when done. */
export function audioStage(n: { audio_upload?: string; audio_status?: string; audio_summary_status?: string; audio_transcript?: string }): string | null {
  if (n.audio_upload && n.audio_upload !== 'done') return 'Aguardando sincronizar com o Mac';
  if (n.audio_status === 'unavailable') return 'Transcrição indisponível no Mac';
  if (n.audio_status === 'error') return 'Falha na transcrição';
  if (n.audio_status !== 'done') return n.audio_status === 'running' ? 'Transcrevendo no Mac…' : 'Na fila para transcrever';
  if (n.audio_summary_status === 'running') return 'Resumindo no Mac…';
  if (n.audio_summary_status === 'error') return 'Falha no resumo — tentando de novo';
  if (!n.audio_summary_status || n.audio_summary_status === 'pending') return 'Na fila para resumir';
  return null;
}
export const summaryTopics = (summary: string) => summary.split('\n').map((l) => l.replace(/^[-•*]\s*/, '').trim()).filter(Boolean);
export const attachment = (id: string) => one<Row>('SELECT * FROM attachments WHERE id = ?', id);

export interface SearchHit { type: 'task' | 'note' | 'event' | 'list'; id: string; title: string; subtitle: string | null; noteId?: string }
export function search(q: string, limit = 60): SearchHit[] {
  const like = `%${q.trim()}%`;
  if (!q.trim()) return [];
  const out: SearchHit[] = [];
  for (const t of all<Row>(`SELECT t.id, t.title, t.status, t.due_date, l.name AS list FROM tasks t LEFT JOIN lists l ON l.id = t.list_id
      WHERE t.deleted_at IS NULL AND (t.title LIKE ? OR t.description LIKE ?) ORDER BY t.status = 'done', t.updated_at DESC LIMIT ?`, like, like, limit))
    out.push({ type: 'task', id: t.id, title: t.title, subtitle: [t.list, t.status === 'done' ? 'concluída' : null].filter(Boolean).join(' · ') || null });
  for (const n of all<Row>(`SELECT DISTINCT n.id, n.title,
      (SELECT json_extract(b.content, '$.text') FROM blocks b WHERE b.note_id = n.id AND b.deleted_at IS NULL AND b.content LIKE ? LIMIT 1) AS snippet
      FROM notes n WHERE n.deleted_at IS NULL AND (n.title LIKE ? OR EXISTS (SELECT 1 FROM blocks b WHERE b.note_id = n.id AND b.deleted_at IS NULL AND b.content LIKE ?))
      ORDER BY n.updated_at DESC LIMIT ?`, like, like, like, limit))
    out.push({ type: 'note', id: n.id, title: n.title || 'Sem título', subtitle: n.snippet ?? null });
  for (const e of all<Row>(`SELECT id, title, start_at FROM events WHERE deleted_at IS NULL AND (title LIKE ? OR description LIKE ? OR location LIKE ?) ORDER BY start_at DESC LIMIT ?`, like, like, like, limit))
    out.push({ type: 'event', id: e.id, title: e.title, subtitle: e.start_at ? new Date(e.start_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : null });
  return out;
}
