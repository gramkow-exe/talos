// HTTP routes for notes, tasks, reminders and attachments.
import type { IncomingMessage } from 'node:http';
import { bus } from '../events.ts';
import type { Store } from '../store.ts';
import type { BrainStore, NoteKind, ReminderStatus } from './store.ts';
import { ntfySettings, sendNtfy, type ReminderService } from './reminders.ts';
import { normalizeRepeat, parseWhen } from './dates.ts';

type Ctx = { req: IncomingMessage; params: Record<string, string>; query: URLSearchParams; body: any };
type Add = (method: string, path: string, handler: (ctx: Ctx) => any) => void;

export class BrainHttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const changed = (noteId?: string, deleted = false) => {
  bus.publish({ type: 'notes.changed', noteId, deleted });
  bus.publish({ type: 'tasks.changed' });
  bus.publish({ type: 'reminders.changed' });
};

/** Accepts ISO, `YYYY-MM-DD HH:mm` or Portuguese ("amanhã 9h"). */
export function whenOrThrow(v: unknown, defaultTime = '09:00'): Date {
  const d = typeof v === 'string' ? parseWhen(v, new Date(), defaultTime) : null;
  if (!d) throw new BrainHttpError(400, `Data/hora inválida: ${v}`);
  return d;
}

export function registerBrainRoutes(add: Add, brain: BrainStore, store: Store, reminders: ReminderService) {
  const noteOr404 = (id: string) => { const n = brain.getNote(id); if (!n) throw new BrainHttpError(404, 'Nota não encontrada'); return n; };
  const defaultTime = () => store.getSetting('brain.defaultTime', '09:00');

  // ---------- notes ----------
  add('GET', '/notes', ({ query }) => {
    const q = query.get('q');
    if (q) return brain.searchNotes(q);
    return brain.listNotes({
      folder: query.get('folder') ?? undefined, kind: (query.get('kind') as NoteKind) ?? undefined,
      archived: query.get('archived') === '1', tag: query.get('tag') ?? undefined,
    });
  });
  add('GET', '/notes/meta', () => ({ folders: brain.folders(), tags: brain.tags() }));
  add('POST', '/notes', ({ body }) => {
    const n = brain.createNote({ title: body?.title, body: body?.body ?? '', kind: body?.kind === 'drawing' ? 'drawing' : 'note', folder: body?.folder, tags: body?.tags, pinned: body?.pinned });
    changed(n.id);
    return n;
  });
  add('GET', '/notes/inbox', () => brain.inbox());
  add('GET', '/notes/daily', () => { const n = brain.daily(); changed(n.id); return n; });
  add('POST', '/notes/capture', ({ body }) => {
    const text = String(body?.text ?? '').trim();
    if (!text) throw new BrainHttpError(400, 'Texto vazio');
    const n = brain.appendToNote(brain.inbox().id, text);
    changed(n.id);
    return n;
  });
  add('GET', '/notes/:id', ({ params }) => noteOr404(params.id));
  add('PUT', '/notes/:id', ({ params, body }) => {
    noteOr404(params.id);
    const n = brain.updateNote(params.id, {
      title: body?.title, body: typeof body?.body === 'string' ? body.body : undefined, folder: body?.folder,
      tags: Array.isArray(body?.tags) ? body.tags : undefined, pinned: body?.pinned, archived: body?.archived,
    });
    changed(n.id);
    return n;
  });
  add('DELETE', '/notes/:id', ({ params }) => { brain.deleteNote(params.id); changed(params.id, true); return { ok: true }; });
  add('GET', '/notes/:id/backlinks', ({ params }) => brain.backlinks(params.id));
  add('GET', '/notes/:id/tasks', ({ params }) => brain.listTasks('all', params.id));

  // ---------- attachments ----------
  add('GET', '/notes/:id/attachments', ({ params }) => brain.listAttachments(params.id));
  add('POST', '/notes/:id/attachments', ({ params, body }) => {
    const a = brain.addAttachment(params.id, body ?? {});
    bus.publish({ type: 'notes.changed', noteId: params.id });
    return a;
  });
  add('GET', '/attachments/:id', ({ params }) => {
    const a = brain.getAttachment(params.id);
    if (!a) throw new BrainHttpError(404, 'Anexo não encontrado');
    return a;
  });
  add('DELETE', '/attachments/:id', ({ params }) => {
    const a = brain.getAttachment(params.id);
    brain.deleteAttachment(params.id);
    if (a) bus.publish({ type: 'notes.changed', noteId: a.noteId });
    return { ok: true };
  });

  // ---------- tasks ----------
  add('GET', '/tasks', ({ query }) => brain.listTasks((query.get('view') as any) ?? 'open', query.get('noteId') ?? undefined));
  add('POST', '/tasks', ({ body }) => {
    const text = String(body?.text ?? '').trim();
    if (!text) throw new BrainHttpError(400, 'Texto vazio');
    const group = typeof body?.group === 'string' ? body.group : undefined;
    const r = brain.addTask(text, { noteId: body?.noteId, group, when: body?.when ? whenOrThrow(body.when, defaultTime()) : null, due: body?.due });
    changed(r.note.id);
    return r;
  });
  add('GET', '/tasks/groups', () => brain.taskGroups());
  add('POST', '/tasks/groups', ({ body }) => {
    const title = String(body?.title ?? '').trim();
    if (!title) throw new BrainHttpError(400, 'Nome vazio');
    const n = brain.taskGroup(title);
    changed(n.id);
    return brain.taskGroups().find((g) => g.id === n.id);
  });
  add('POST', '/tasks/:id/move', ({ params, body }) => {
    if (!brain.getTask(params.id)) throw new BrainHttpError(404, 'Tarefa não encontrada');
    try {
      const r = brain.moveTask(params.id, {
        beforeId: typeof body?.beforeId === 'string' ? body.beforeId : null,
        noteId: typeof body?.noteId === 'string' ? body.noteId : undefined,
        group: typeof body?.group === 'string' ? body.group : undefined,
      });
      for (const id of r.notes) bus.publish({ type: 'notes.changed', noteId: id });
      bus.publish({ type: 'tasks.changed' });
      bus.publish({ type: 'reminders.changed' });
      return r.task;
    } catch (e: any) { throw new BrainHttpError(400, e.message); }
  });
  add('POST', '/tasks/:id/toggle', ({ params, body }) => {
    const r = brain.toggleTask(params.id, typeof body?.done === 'boolean' ? body.done : undefined);
    changed(r.note.id);
    return r;
  });
  add('PUT', '/tasks/:id/reminder', ({ params, body }) => {
    const n = brain.setTaskReminder(params.id, body?.when ? whenOrThrow(body.when, defaultTime()) : null);
    changed(n.id);
    return n;
  });

  // ---------- reminders ----------
  add('GET', '/reminders', ({ query }) => brain.listReminders({ status: (query.get('status') as ReminderStatus | 'active') ?? undefined }));
  add('POST', '/reminders', ({ body }) => {
    const title = String(body?.title ?? '').trim();
    if (!title) throw new BrainHttpError(400, 'Título é obrigatório');
    const repeat = body?.repeat ? normalizeRepeat(String(body.repeat)) : null;
    if (body?.repeat && !repeat) throw new BrainHttpError(400, `Repetição inválida: ${body.repeat}`);
    const r = brain.createReminder({ title, body: body?.body, remindAt: whenOrThrow(body?.when ?? body?.remindAt, defaultTime()).toISOString(), repeat, noteId: body?.noteId });
    bus.publish({ type: 'reminders.changed' });
    return r;
  });
  add('PUT', '/reminders/:id', ({ params, body }) => {
    const r = brain.updateReminder(params.id, {
      title: body?.title, body: body?.body,
      remindAt: body?.when ? whenOrThrow(body.when, defaultTime()).toISOString() : undefined,
      repeat: body?.repeat === null ? null : body?.repeat ? normalizeRepeat(String(body.repeat)) : undefined,
      status: body?.when ? 'pending' : undefined,
    });
    bus.publish({ type: 'reminders.changed' });
    return r;
  });
  add('POST', '/reminders/:id/snooze', ({ params, body }) => {
    const until = body?.until ? whenOrThrow(body.until, defaultTime()) : new Date(Date.now() + (Number(body?.minutes) || 10) * 60_000);
    const r = brain.snoozeReminder(params.id, until);
    changed(r.noteId ?? undefined);
    return r;
  });
  add('POST', '/reminders/:id/done', ({ params }) => { const r = brain.completeReminder(params.id); changed(r.noteId ?? undefined); return r; });
  add('DELETE', '/reminders/:id', ({ params }) => { brain.deleteReminder(params.id); changed(); return { ok: true }; });
  add('POST', '/reminders/:id/test', async ({ params }) => {
    const r = brain.getReminder(params.id);
    if (!r) throw new BrainHttpError(404, 'Lembrete não encontrado');
    await reminders.fire(r);
    return { ok: true };
  });

  // ---------- settings ----------
  add('GET', '/settings/brain', () => ({ ntfy: ntfySettings(store), defaultTime: defaultTime() }));
  add('PUT', '/settings/brain', ({ body }) => {
    if (body?.ntfy) store.setSetting('ntfy', { ...ntfySettings(store), ...body.ntfy });
    if (typeof body?.defaultTime === 'string' && /^\d{1,2}:\d{2}$/.test(body.defaultTime)) store.setSetting('brain.defaultTime', body.defaultTime);
    return { ntfy: ntfySettings(store), defaultTime: defaultTime() };
  });
  add('POST', '/settings/brain/test-ntfy', async () => {
    await sendNtfy({ ...ntfySettings(store), enabled: true }, { title: 'Talos', message: 'Teste de notificação do seu segundo cérebro ✅', tags: ['white_check_mark'] });
    return { ok: true };
  });
}
