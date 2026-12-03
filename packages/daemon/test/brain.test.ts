import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'talos-brain-'));
process.env.TALOS_DATA_DIR = dir;
process.env.TALOS_LOG_DIR = dir;

let md: any, dates: any, Store: any, openDb: any, BrainStore: any, ReminderService: any, bus: any;
before(async () => {
  md = await import('../src/brain/markdown.ts');
  dates = await import('../src/brain/dates.ts');
  ({ Store } = await import('../src/store.ts'));
  ({ openDb } = await import('../src/db.ts'));
  ({ BrainStore } = await import('../src/brain/store.ts'));
  ({ ReminderService } = await import('../src/brain/reminders.ts'));
  ({ bus } = await import('../src/events.ts'));
});

const fresh = () => { const db = openDb(join(dir, `db-${Math.random()}.db`)); return { store: new Store(db), brain: new BrainStore(db) }; };
const local = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi);

test('parseTasks: nesting, ids, metadata', () => {
  const body = [
    '# Projeto',
    '- [ ] Pai ⏫ 📅 2026-12-05',
    '  - [x] Filho A ✅ 2026-12-01',
    '  - [ ] Filho B (@2026-12-03 14:30)',
    '    - [ ] Neto',
    '- [ ] Outro 🔁 every week',
    'texto solto',
    '  - [ ] após texto',
    '```',
    '- [ ] dentro de código',
    '```',
    '- [ ] ',
  ].join('\n');
  const r = md.parseTasks(body, { now: local(2026, 12, 1, 10) });
  assert.equal(r.tasks.length, 6);
  const [pai, a, b, neto, outro, apos] = r.tasks;
  assert.equal(pai.text, 'Pai'); assert.equal(pai.priority, 2); assert.equal(pai.due, '2026-12-05'); assert.equal(pai.parentId, null);
  assert.equal(a.parentId, pai.id); assert.equal(a.done, true); assert.equal(a.doneAt, '2026-12-01');
  assert.equal(b.parentId, pai.id); assert.equal(b.remindLocal, '2026-12-03 14:30');
  assert.equal(b.remindAt, local(2026, 12, 3, 14, 30).toISOString());
  assert.equal(neto.parentId, b.id); assert.equal(neto.depth, 2);
  assert.equal(outro.repeat, 'weekly');
  assert.equal(apos.parentId, null, 'prose breaks nesting');
  assert.ok(r.changed);
  assert.match(r.body, /- \[ \] Pai ⏫ 📅 2026-12-05 \^t-[0-9a-f]{6}/);
  assert.ok(r.body.includes('- [ ] dentro de código\n'), 'code fences untouched');
  // Re-parsing keeps the same ids and makes no changes.
  const again = md.parseTasks(r.body, { now: local(2026, 12, 1, 10) });
  assert.equal(again.changed, false);
  assert.deepEqual(again.tasks.map((t: any) => t.id), r.tasks.map((t: any) => t.id));
});

test('parseTasks rewrites natural reminders and dedupes ids', () => {
  const r = md.parseTasks('- [ ] ligar (@amanhã 9h) ^t-aaaaaa\n- [ ] copiado ^t-aaaaaa', { now: local(2026, 12, 1, 10) });
  assert.match(r.body, /ligar \(@2026-12-02 09:00\) \^t-aaaaaa/);
  assert.notEqual(r.tasks[1].id, 't-aaaaaa');
});

test('toggleTask marks done and spawns the next repeat', () => {
  const body = '- [ ] Pagar aluguel 🔁 every month 📅 2026-12-05 (@2026-12-05 09:00) ^t-111111';
  const r = md.toggleTask(body, 't-111111', undefined, local(2026, 12, 5, 10));
  const lines = r.body.split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^- \[ \] Pagar aluguel 🔁 every month 📅 2027-01-05 \(@2027-01-05 09:00\) \^t-/);
  assert.equal(lines[1], '- [x] Pagar aluguel 🔁 every month 📅 2026-12-05 (@2026-12-05 09:00) ✅ 2026-12-05 ^t-111111');
  const back = md.toggleTask(lines[1], 't-111111', false);
  assert.equal(back.body, '- [ ] Pagar aluguel 🔁 every month 📅 2026-12-05 (@2026-12-05 09:00) ^t-111111');
});

test('parseWhen understands Portuguese', () => {
  const ref = local(2026, 12, 1, 10); // Tuesday
  assert.equal(dates.localStamp(dates.parseWhen('amanhã 9h', ref)), '2026-12-02 09:00');
  assert.equal(dates.localStamp(dates.parseWhen('hoje 14:30', ref)), '2026-12-01 14:30');
  assert.equal(dates.localStamp(dates.parseWhen('sexta', ref)), '2026-12-04 09:00');
  assert.equal(dates.localStamp(dates.parseWhen('seg 8h15', ref)), '2026-12-07 08:15');
  assert.equal(dates.localStamp(dates.parseWhen('25/12 8h', ref)), '2026-12-25 08:00');
  assert.equal(dates.localStamp(dates.parseWhen('daqui 10 min', ref)), '2026-12-01 10:10');
  assert.equal(dates.localStamp(dates.parseWhen('9h', ref)), '2026-12-02 09:00', 'past time today → tomorrow');
  assert.equal(dates.parseWhen('blá blá', ref), null);
});

test('store: notes index tasks, search and backlinks', () => {
  const { brain } = fresh();
  const a = brain.createNote({ body: '# Mercado\n- [ ] comprar café\n  - [ ] filtro\n#casa' });
  assert.equal(a.title, 'Mercado');
  assert.deepEqual(a.tags, ['casa']);
  const tasks = brain.listTasks('all', a.id);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[1].parentId, tasks[0].id);
  const b = brain.createNote({ body: 'Ver [[Mercado]] amanhã' });
  assert.equal(brain.backlinks(a.id)[0].id, b.id);
  assert.equal(brain.searchNotes('cafe')[0].id, a.id, 'accent-insensitive search');
  const t = brain.toggleTask(tasks[0].id);
  assert.equal(t.task.done, true);
  assert.match(t.note.body, /- \[x\] comprar café ✅/);
});

test('store: completion time is recorded, kept across edits, cleared on reopen; done list is newest first', () => {
  const { brain } = fresh();
  const n = brain.createNote({ body: '# T\n- [ ] a\n- [ ] b\n- [x] velha ✅ 2020-01-01' });
  const [a, b, old] = brain.listTasks('all', n.id);
  assert.equal(old.doneTime, null, 'an old completion has no known time');
  const ta = brain.toggleTask(a.id).task;
  assert.ok(ta.doneTime, 'time recorded on completion');
  const tb = brain.toggleTask(b.id).task;
  assert.ok(tb.doneTime >= ta.doneTime);
  brain.updateNote(n.id, { body: brain.getNote(n.id).body + '\n- [ ] c' });
  assert.equal(brain.getTask(a.id).doneTime, ta.doneTime, 'editing the note keeps the time');
  const done = brain.listTasks('done').map((t: any) => t.text);
  assert.equal(done.at(-1), 'velha', 'older day last');
  assert.equal(brain.toggleTask(a.id).task.doneTime, null, 'reopening clears it');
});

test('store: tasks move between groups and reorder with their sub-items and reminders', () => {
  const { brain } = fresh();
  const a = brain.createNote({ body: '# A\n- [ ] um (@2030-01-01 09:00)\n  - [ ] sub\n- [ ] dois\n\nfim' });
  const [um, sub, dois] = brain.listTasks('all', a.id);
  // reorder inside the note
  brain.moveTask(dois.id, { beforeId: um.id });
  assert.deepEqual(brain.listTasks('all', a.id).map((t: any) => t.text), ['dois', 'um', 'sub']);
  // to a brand-new group: created in the Tasks folder, keeps id, sub-item and reminder
  const moved = brain.moveTask(um.id, { group: 'Trabalho' }).task;
  const g = brain.getNote(moved.noteId);
  assert.equal(g.title, 'Trabalho');
  assert.equal(g.folder, 'Tarefas');
  assert.equal(moved.id, um.id);
  assert.equal(brain.getTask(sub.id).parentId, um.id);
  assert.equal(brain.getTask(sub.id).noteId, g.id);
  assert.equal(brain.getReminder(`rem_${um.id}`).noteId, g.id, 'reminder follows the task');
  assert.match(brain.getNote(a.id).body, /^# A\n- \[ \] dois \^t-[a-z0-9]+\n\nfim$/);
  // before a nested task: becomes its sibling with its indentation
  brain.moveTask(dois.id, { beforeId: sub.id });
  assert.equal(brain.getTask(dois.id).parentId, um.id);
  assert.throws(() => brain.moveTask(um.id, { beforeId: sub.id }), /dentro dela mesma/);
  // new tasks go right after the last checklist, groups are listed
  const t = brain.addTask('três', { group: 'trabalho' }).task;
  assert.equal(t.noteId, g.id, 'group match is case-insensitive');
  assert.deepEqual(brain.listTasks('all', g.id).map((x: any) => x.text), ['um', 'dois', 'sub', 'três']);
  assert.ok(brain.taskGroups().some((x: any) => x.title === 'Inbox'));
  assert.ok(brain.taskGroups().some((x: any) => x.id === g.id));
});

test('reminders: task line reminder fires on macOS + ntfy, re-arms when edited', async () => {
  const { store, brain } = fresh();
  const sent: any[] = [];
  const svc = new ReminderService(brain, store, async (_s: any, m: any) => { sent.push(m); });
  const events: any[] = [];
  const off = bus.subscribe((e: any) => events.push(e));
  const n = brain.createNote({ body: '- [ ] pagar boleto (@2026-12-01 09:00)' });
  const [task] = brain.listTasks('all', n.id);
  assert.equal(brain.listReminders()[0].taskId, task.id);

  assert.equal((await svc.tick(local(2026, 12, 1, 8, 59))).length, 0);
  assert.equal((await svc.tick(local(2026, 12, 1, 9, 0, ))).length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /pagar boleto/);
  assert.ok(events.some((e) => e.type === 'notify' && e.kind === 'reminder'));
  assert.equal(brain.listReminders()[0].status, 'fired');
  assert.equal((await svc.tick(local(2026, 12, 1, 9, 1))).length, 0, 'fires once');

  brain.snoozeReminder(brain.listReminders()[0].id, local(2026, 12, 1, 9, 10));
  assert.match(brain.getNote(n.id).body, /\(@2026-12-01 09:10\)/, 'snooze rewrites the note');
  assert.equal((await svc.tick(local(2026, 12, 1, 9, 10))).length, 1);

  brain.completeReminder(brain.listReminders()[0].id);
  assert.equal(brain.getTask(task.id).done, true);
  off();
});

test('reminders: standalone repeat advances, sleep catch-up fires once as late', async () => {
  const { store, brain } = fresh();
  const sent: any[] = [];
  const svc = new ReminderService(brain, store, async (_s: any, m: any) => { sent.push(m); });
  const r = brain.createReminder({ title: 'Remédio', remindAt: local(2026, 12, 1, 8).toISOString(), repeat: 'daily' });
  // Mac slept from 7h to 11h.
  await svc.tick(local(2026, 12, 1, 11));
  assert.equal(sent.length, 1);
  assert.match(sent[0].message, /Atrasado/);
  assert.equal(brain.getReminder(r.id).remindAt, local(2026, 12, 2, 8).toISOString());
  assert.equal(brain.getReminder(r.id).status, 'pending');
  // Stale (> 24h) reminders are skipped silently.
  brain.createReminder({ title: 'Velho', remindAt: local(2026, 11, 1, 8).toISOString() });
  await svc.tick(local(2026, 12, 1, 11, 1));
  assert.equal(sent.length, 1);
});

test('addTask goes to Inbox with a reminder', () => {
  const { brain } = fresh();
  const { task, note } = brain.addTask('ligar pro contador', { when: local(2026, 12, 2, 9) });
  assert.equal(note.title, 'Inbox');
  assert.equal(task.remindAt, local(2026, 12, 2, 9).toISOString());
  assert.equal(brain.listReminders().length, 1);
});
