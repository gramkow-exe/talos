// Domain view of the replica: typed rows, queries for each screen, and actions that build
// mutations (shared rules come from @talos/core so the phone behaves the same).
import { keyBetween, nextDate, parseWhen, toggleTask as coreToggle, upsert, remove, uuidv7, legacyRepeatToRrule, normalizeRepeat, type Mutation, type TaskRow } from '@talos/core';
import { ymdOf, fromYmd } from '@talos/ui';
import { rows, byId, mutate, ordCmp, json, type Row } from './store.ts';

export type Task = Row & TaskRow;
export type List = Row & { name: string; icon: string | null; color: string | null; ord: string; folder_id: string | null; system_key: string | null };
export type Note = Row & { kind: string; title: string; icon: string | null; cover: string | null; folder_id: string | null; pinned: number; archived: number; drawing: string | null };
export type Block = Row & { note_id: string; parent_id: string | null; ord: string; type: string; content: string; ref_type: string | null; ref_id: string | null };
export type Folder = Row & { parent_id: string | null; name: string; icon: string | null; color: string | null; ord: string };
export type Tag = Row & { name: string; color: string | null };
export type Reminder = Row & { target_type: string | null; target_id: string | null; title: string; body: string; remind_at: string; rrule: string | null; status: string; snoozed_until: string | null };
export type Calendar = Row & { source: string; account: string | null; name: string; color: string | null; enabled: number; is_default: number };
export type CalEvent = Row & { calendar_id: string; title: string; description: string; location: string | null; meeting_url: string | null; start_at: string; end_at: string; all_day: number; rrule: string | null; status: string; attendees: string };
export type Attachment = Row & { owner_type: string | null; owner_id: string | null; kind: string; filename: string; mime: string; size: number; duration_ms: number | null; transcript: string | null; transcript_status: string | null; upload_status: string };

export const today = () => ymdOf(new Date());
export const addDaysYmd = (ymd: string, n: number) => { const d = fromYmd(ymd); d.setDate(d.getDate() + n); return ymdOf(d); };

// ── lists & tasks ────────────────────────────────────────────────────────
export const lists = () => rows<List>('lists').sort((a, b) => (a.system_key === 'inbox' ? -1 : b.system_key === 'inbox' ? 1 : ordCmp(a, b)));
export const inbox = () => rows<List>('lists').find((l) => l.system_key === 'inbox');
export const tasks = () => rows<Task>('tasks');
export const openTasks = () => tasks().filter((t) => t.status !== 'done' && t.status !== 'cancelled');
export const children = (parentId: string) => tasks().filter((t) => t.parent_id === parentId).sort(ordCmp);
export const tasksOfList = (listId: string, opts: { done?: boolean } = {}) =>
  tasks().filter((t) => t.list_id === listId && !t.parent_id && (opts.done ? true : t.status !== 'done')).sort(ordCmp);
export const dueOn = (ymd: string) => openTasks().filter((t) => t.due_date === ymd && !t.is_habit).sort(byTime);
export const overdue = () => { const d = today(); return openTasks().filter((t) => t.due_date && t.due_date < d && !t.is_habit).sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1)); };
export const doneOn = (ymd: string) => tasks().filter((t) => t.status === 'done' && t.completed_at && ymdOf(new Date(t.completed_at)) === ymd);
export const byTime = (a: Task, b: Task) => (a.due_time ?? '99') < (b.due_time ?? '99') ? -1 : (a.due_time ?? '99') > (b.due_time ?? '99') ? 1 : b.priority - a.priority;
export const listCount = (listId: string) => openTasks().filter((t) => t.list_id === listId && !t.parent_id).length;
export const remindersOf = (type: string, id: string) => rows<Reminder>('reminders').filter((r) => r.target_type === type && r.target_id === id);

export const habits = () => tasks().filter((t) => t.is_habit && t.status !== 'cancelled').sort(ordCmp);
export function habitLogs(taskId: string) { return rows('habit_logs').filter((h) => h.task_id === taskId).map((h) => h.date as string); }
export function habitStreak(taskId: string): { streak: number; total: number; doneToday: boolean } {
  const set = new Set(habitLogs(taskId));
  let d = today(); const doneToday = set.has(d);
  if (!doneToday) d = addDaysYmd(d, -1);
  let streak = 0;
  while (set.has(d)) { streak++; d = addDaysYmd(d, -1); }
  return { streak, total: set.size, doneToday };
}

function lastOrd(items: { ord: string }[]) { return items.length ? items.map((i) => i.ord).sort().at(-1)! : null; }

export interface NewTask { title: string; listId?: string | null; parentId?: string | null; noteId?: string | null; due?: string | null; time?: string | null; priority?: number; rrule?: string | null; isHabit?: boolean; tagIds?: string[]; remindAt?: string | null; description?: string }
export function newTaskMutations(t: NewTask): { id: string; ms: Mutation[] } {
  const listId = t.listId || (t.parentId ? byId<Task>('tasks', t.parentId)?.list_id : null) || inbox()?.id || 'list_inbox';
  const siblings = tasks().filter((x) => x.list_id === listId && (x.parent_id ?? null) === (t.parentId ?? null));
  const id = uuidv7();
  const ms: Mutation[] = [upsert('tasks', id, {
    list_id: listId, parent_id: t.parentId ?? null, note_id: t.noteId ?? null, title: t.title.trim(), description: t.description ?? '',
    status: 'todo', priority: t.priority ?? 0, due_date: t.due ?? null, due_time: t.time ?? null, start_at: null, end_at: null,
    rrule: t.rrule ?? null, is_habit: t.isHabit ? 1 : 0, habit_target: null, completed_at: null, ord: keyBetween(lastOrd(siblings), null),
  })];
  for (const tag of t.tagIds ?? []) ms.push(upsert('entity_tags', uuidv7(), { entity_type: 'task', entity_id: id, tag_id: tag }));
  if (t.remindAt) ms.push(upsert('reminders', uuidv7(), { target_type: 'task', target_id: id, title: t.title.trim(), body: '', remind_at: t.remindAt, rrule: null, status: 'pending', fired_at: null, snoozed_until: null }));
  return { id, ms };
}
export async function createTask(t: NewTask) { const { id, ms } = newTaskMutations(t); await mutate(ms); return id; }
export const updateTask = (id: string, fields: Partial<Task>) => mutate([upsert('tasks', id, fields)]);
export async function toggleTask(t: Task) {
  const done = t.status !== 'done';
  const siblings = tasks().filter((x) => x.list_id === t.list_id && x.parent_id === t.parent_id && x.ord > t.ord).sort(ordCmp);
  await mutate(coreToggle(t, done, { reminders: remindersOf('task', t.id) as any, nextSiblingOrd: siblings[0]?.ord ?? null }));
}
export function deleteTask(id: string) {
  const ms: Mutation[] = [remove('tasks', id)];
  for (const c of children(id)) ms.push(remove('tasks', c.id));
  for (const r of remindersOf('task', id)) ms.push(remove('reminders', r.id));
  for (const b of rows<Block>('blocks').filter((b) => b.ref_type === 'task' && b.ref_id === id)) ms.push(remove('blocks', b.id));
  return mutate(ms);
}
export function setTaskReminder(task: Task, at: string | null) {
  const existing = remindersOf('task', task.id).filter((r) => r.status === 'pending');
  const ms: Mutation[] = existing.map((r) => remove('reminders', r.id));
  if (at) ms.push(upsert('reminders', existing[0]?.id ?? uuidv7(), { target_type: 'task', target_id: task.id, title: task.title, body: '', remind_at: at, rrule: null, status: 'pending', fired_at: null, snoozed_until: null }));
  return mutate(ms);
}
export function moveTask(id: string, listId: string, beforeOrd: string | null = null) {
  const sib = tasks().filter((x) => x.list_id === listId && !x.parent_id && x.id !== id).sort(ordCmp);
  const idx = beforeOrd ? sib.findIndex((s) => s.ord === beforeOrd) : sib.length;
  const ord = keyBetween(idx > 0 ? sib[idx - 1].ord : null, idx >= 0 && idx < sib.length ? sib[idx].ord : null);
  return mutate([upsert('tasks', id, { list_id: listId, ord })]);
}
export async function createList(name: string, icon = '📋', color: string | null = null) {
  const id = uuidv7();
  await mutate([upsert('lists', id, { name, icon, color, ord: keyBetween(lastOrd(lists()), null), folder_id: null, system_key: null })]);
  return id;
}

// ── tags ─────────────────────────────────────────────────────────────────
export const tags = () => rows<Tag>('tags').sort((a, b) => a.name.localeCompare(b.name));
export const tagsOf = (type: string, id: string) => {
  const ids = new Set(rows('entity_tags').filter((e) => e.entity_type === type && e.entity_id === id).map((e) => e.tag_id));
  return tags().filter((t) => ids.has(t.id));
};
export const taggedWith = (tagId: string) => rows('entity_tags').filter((e) => e.tag_id === tagId);
export async function addTag(type: string, entityId: string, name: string) {
  let tag = tags().find((t) => t.name.toLowerCase() === name.toLowerCase());
  const ms: Mutation[] = [];
  if (!tag) { const id = uuidv7(); ms.push(upsert('tags', id, { name, color: null })); tag = { id } as Tag; }
  if (!rows('entity_tags').some((e) => e.entity_type === type && e.entity_id === entityId && e.tag_id === tag!.id)) ms.push(upsert('entity_tags', uuidv7(), { entity_type: type, entity_id: entityId, tag_id: tag.id }));
  await mutate(ms);
}
export const removeTag = (type: string, entityId: string, tagId: string) =>
  mutate(rows('entity_tags').filter((e) => e.entity_type === type && e.entity_id === entityId && e.tag_id === tagId).map((e) => remove('entity_tags', e.id)));

// ── notes, folders, blocks ───────────────────────────────────────────────
export const folders = () => rows<Folder>('folders').sort(ordCmp);
export const notes = () => rows<Note>('notes').filter((n) => !n.archived).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
export const blocksOf = (noteId: string) => rows<Block>('blocks').filter((b) => b.note_id === noteId);
export function noteText(noteId: string, max = 140) {
  const bs = blocksOf(noteId).sort(ordCmp);
  return bs.map((b) => json<any>(b.content, {}).text ?? '').filter(Boolean).join(' · ').slice(0, max);
}
export async function createNote(fields: { title?: string; folderId?: string | null; kind?: string; icon?: string | null } = {}) {
  const id = uuidv7();
  await mutate([
    upsert('notes', id, { kind: fields.kind ?? 'note', title: fields.title ?? '', icon: fields.icon ?? null, cover: null, folder_id: fields.folderId ?? null, pinned: 0, archived: 0, drawing: null }),
    upsert('blocks', uuidv7(), { note_id: id, parent_id: null, ord: keyBetween(null, null), type: 'paragraph', content: JSON.stringify({ text: '' }), ref_type: null, ref_id: null }),
  ]);
  return id;
}
export const updateNote = (id: string, fields: Partial<Note>) => mutate([upsert('notes', id, fields)]);
export function deleteNote(id: string) { return mutate([remove('notes', id), ...blocksOf(id).map((b) => remove('blocks', b.id))]); }
export async function createFolder(name: string, parentId: string | null = null) {
  const id = uuidv7();
  await mutate([upsert('folders', id, { parent_id: parentId, name, icon: null, color: null, ord: keyBetween(lastOrd(folders().filter((f) => f.parent_id === parentId)), null) })]);
  return id;
}
export const renameFolder = (id: string, name: string) => mutate([upsert('folders', id, { name })]);
export function deleteFolder(id: string) {
  // Notes and sub-folders move up one level; nothing is lost.
  const f = byId<Folder>('folders', id);
  const ms: Mutation[] = [remove('folders', id)];
  for (const n of rows<Note>('notes').filter((n) => n.folder_id === id)) ms.push(upsert('notes', n.id, { folder_id: f?.parent_id ?? null }));
  for (const c of folders().filter((c) => c.parent_id === id)) ms.push(upsert('folders', c.id, { parent_id: f?.parent_id ?? null }));
  return mutate(ms);
}

// ── favorites ────────────────────────────────────────────────────────────
export const favorites = () => rows('favorites').sort(ordCmp as any);
export const isFavorite = (type: string, id: string) => rows('favorites').some((f) => f.entity_type === type && f.entity_id === id);
export function toggleFavorite(type: string, id: string) {
  const f = rows('favorites').find((x) => x.entity_type === type && x.entity_id === id);
  return mutate([f ? remove('favorites', f.id) : upsert('favorites', uuidv7(), { entity_type: type, entity_id: id, ord: keyBetween(lastOrd(favorites() as any), null) })]);
}

// ── calendar ─────────────────────────────────────────────────────────────
export const calendars = () => rows<Calendar>('calendars');
export const calendarColor = (id: string) => byId<Calendar>('calendars', id)?.color ?? '#3B82F6';
export function defaultCalendarId() { return calendars().find((c) => c.is_default)?.id ?? calendars().find((c) => c.source === 'local')?.id ?? null; }
/** Events overlapping [from, to), with local RRULE events expanded. */
export function eventsBetween(from: Date, to: Date): (CalEvent & { occ: string })[] {
  const enabled = new Set(calendars().filter((c) => c.enabled).map((c) => c.id));
  const out: (CalEvent & { occ: string })[] = [];
  for (const e of rows<CalEvent>('events')) {
    if (e.status === 'cancelled' || (enabled.size && !enabled.has(e.calendar_id) && byId('calendars', e.calendar_id))) continue;
    const s = new Date(e.start_at), en = new Date(e.end_at);
    if (!e.rrule) { if (s < to && en > from) out.push({ ...e, occ: e.start_at }); continue; }
    const dur = en.getTime() - s.getTime();
    let ymd: string | null = ymdOf(s); let guard = 0;
    while (ymd && guard++ < 800) {
      const d = fromYmd(ymd); d.setHours(s.getHours(), s.getMinutes(), 0, 0);
      if (d >= to) break;
      if (d.getTime() + dur > from.getTime()) out.push({ ...e, start_at: d.toISOString(), end_at: new Date(d.getTime() + dur).toISOString(), occ: d.toISOString() });
      ymd = nextDate(e.rrule, ymdOf(s), ymd);
    }
  }
  return out.sort((a, b) => (a.start_at < b.start_at ? -1 : 1));
}
export async function createEvent(f: { title: string; start: Date; end: Date; allDay?: boolean; location?: string; meetingUrl?: string; calendarId?: string | null; description?: string; rrule?: string | null }) {
  let calendarId = f.calendarId ?? defaultCalendarId();
  const ms: Mutation[] = [];
  if (!calendarId) { calendarId = uuidv7(); ms.push(upsert('calendars', calendarId, { source: 'local', account: null, external_id: null, name: 'Talos', color: '#F2542D', enabled: 1, is_default: 1, sync_token: null })); }
  const id = uuidv7();
  ms.push(upsert('events', id, { calendar_id: calendarId, title: f.title, description: f.description ?? '', location: f.location ?? null, meeting_url: f.meetingUrl ?? extractMeetingUrl(`${f.location ?? ''} ${f.description ?? ''}`), start_at: f.start.toISOString(), end_at: f.end.toISOString(), all_day: f.allDay ? 1 : 0, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, rrule: f.rrule ?? null, status: 'confirmed', attendees: '[]', external_id: null, etag: null }));
  await mutate(ms);
  return id;
}
export const updateEvent = (id: string, fields: Partial<CalEvent>) => mutate([upsert('events', id, fields)]);
export const deleteEvent = (id: string) => mutate([remove('events', id)]);
export function extractMeetingUrl(s: string): string | null {
  const m = s.match(/https?:\/\/[^\s<>"]*(zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|meet\.jit\.si)[^\s<>"]*/i);
  return m ? m[0] : null;
}

// ── natural language quick add ("Ligar contador amanhã 9h #fiscal !2 todo dia") ──
export interface Parsed { title: string; due: string | null; time: string | null; priority: number; tags: string[]; rrule: string | null; listName: string | null; remindAt: string | null; isEvent: boolean; durationMin: number }
export function parseQuickAdd(input: string, ref = new Date()): Parsed {
  let s = ` ${input} `;
  const tagsFound: string[] = [];
  s = s.replace(/\s#([\p{L}\p{N}_-]+)/gu, (_, t) => { tagsFound.push(t); return ' '; });
  let listName: string | null = null;
  s = s.replace(/\s@([\p{L}\p{N}_-]+)/u, (_, l) => { listName = l; return ' '; });
  let priority = 0;
  s = s.replace(/\s(!{1,3}|![123]|p[123])(?=\s)/i, (_, p: string) => { priority = /^![123]$/.test(p) ? Number(p[1]) : p.startsWith('!') ? p.length : 4 - Number(p[1]); return ' '; });
  let rrule: string | null = null;
  s = s.replace(/\s(tod[oa]s?\s(?:os\s|as\s)?(?:dia|dias|semana|m[eê]s|ano|dias [uú]teis)|diariamente|semanalmente|mensalmente|anualmente)(?=\s)/i, (_, r: string) => {
    const v = r.toLowerCase().replace('diariamente', 'todo dia').replace('semanalmente', 'toda semana').replace('mensalmente', 'todo mes').replace('anualmente', 'todo ano');
    rrule = legacyRepeatToRrule(normalizeRepeat(v.replace(/^tod[oa]s?\s(os\s|as\s)?/, '').replace(/^dias$/, 'dia')) ?? '');
    return ' ';
  });
  let durationMin = 30;
  s = s.replace(/\spor\s(\d+)\s?(min|h)\b/i, (_, n, u) => { durationMin = Number(n) * (u.toLowerCase() === 'h' ? 60 : 1); return ' '; });
  const isEvent = /^\s*(reuni[aã]o|call|meet|evento|almo[cç]o|consulta)\b/i.test(input);
  // Longest trailing (or leading) run of words that parses as a date/time.
  const words = s.trim().split(/\s+/).filter(Boolean);
  let due: string | null = null, time: string | null = null, cut = words.length, start = 0;
  for (let i = 0; i < words.length; i++) {
    const tail = words.slice(i).join(' ');
    const d = parseWhen(tail, ref);
    if (d && !/^\d+$/.test(tail) && !/^\d+\s*(m|min|mins|minutos?|d|dias?|sem|semanas?)$/i.test(tail)) { cut = i; due = ymdOf(d); time = /\d(h|:)|\bas\b|às/i.test(tail) || /^(daqui|em)\b/i.test(tail) ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : null; break; }
  }
  if (!due) for (let j = Math.min(4, words.length - 1); j >= 1; j--) {
    const head = words.slice(0, j).join(' ');
    const d = parseWhen(head, ref);
    if (d && !/^\d+$/.test(head)) { start = j; due = ymdOf(d); time = /\d(h|:)/.test(head) ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : null; break; }
  }
  const title = words.slice(start, cut).join(' ').replace(/\s+(às|as|em|no|na|para)$/i, '').trim();
  const remindAt = due && time ? new Date(`${due}T${time}:00`).toISOString() : null;
  return { title: title || input.trim(), due, time, priority, tags: tagsFound, rrule, listName, remindAt, isEvent, durationMin };
}
export async function quickAdd(input: string, defaults: { listId?: string | null; due?: string | null } = {}) {
  const p = parseQuickAdd(input);
  if (p.isEvent && p.due && p.time) {
    const start = new Date(`${p.due}T${p.time}:00`);
    return { kind: 'event' as const, id: await createEvent({ title: p.title, start, end: new Date(start.getTime() + p.durationMin * 60000), rrule: p.rrule }) };
  }
  const list = p.listName ? lists().find((l) => l.name.toLowerCase().startsWith(p.listName!.toLowerCase())) : null;
  const tagIds: string[] = [];
  const ms: Mutation[] = [];
  for (const name of p.tags) {
    let t = tags().find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!t) { const id = uuidv7(); ms.push(upsert('tags', id, { name, color: null })); tagIds.push(id); } else tagIds.push(t.id);
  }
  const { id, ms: tms } = newTaskMutations({ title: p.title, listId: list?.id ?? defaults.listId, due: p.due ?? defaults.due ?? (p.rrule ? today() : null), time: p.time, priority: p.priority, rrule: p.rrule, tagIds, remindAt: p.remindAt });
  await mutate([...ms, ...tms]);
  return { kind: 'task' as const, id };
}

/** Emoji icon of a list, or '' for system/legacy symbol names like "inbox". */
export const listIcon = (l: { icon: string | null } | undefined) => (l?.icon && !/^[a-z_.]+$/.test(l.icon) ? l.icon : '');
