import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';
import { Store } from '../src/store.ts';
import { BrainStore } from '../src/brain/store.ts';
import { migrateV1toV2 } from '../src/migrate/v1-to-v2.ts';

test('v1 → v2: inbox, task groups, notes with tasks, repeat, reminders, agents vs flows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'talos-mig-'));
  const v1 = openDb(join(dir, 'v1.db'));
  const store = new Store(v1);
  const brain = new BrainStore(v1, { defaultTime: () => '09:00' });
  const now = new Date('2026-12-01T12:00:00Z');

  const inbox = brain.inbox();
  brain.updateNote(inbox.id, { body: '# Inbox\n\n- [ ] Pai ⏫ 📅 2026-12-05 (@2026-12-05 09:00)\n  - [ ] Filho\n- [x] Feito ✅ 2026-11-30\n- [ ] Semanal 🔁 every week 📅 2026-12-08\n' });
  const g = brain.createNote({ title: 'Compras', folder: 'Tarefas', body: '# Compras\n\n- [ ] Leite\n' });
  const n = brain.createNote({ title: 'Reunião', folder: 'Projetos/X', body: '# Reunião\n\nPauta #trabalho\n\n- [ ] Enviar ata\n\nVer [[Compras]]' });
  void g; void n; void now;

  const node = (id: string, type: string, config: any = {}) => ({ id, type, name: id, position: { x: 0, y: 0 }, config });
  const settings = { concurrency: 1, timeoutSec: 60, retry: { max: 0, backoffSec: 1 }, resumeOnBoot: true, notifyOn: 'error', resultMode: 'inbox' } as any;
  store.saveFlow({ id: 'bot1', name: 'Bot', description: '', kind: 'bot', enabled: true, settings,
    nodes: [node('t', 'trigger.manual'), node('ai', 'ai.claude', { prompt: 'Olá', skill: 'x' }), node('r', 'human.result')], edges: [] } as any);
  store.saveFlow({ id: 'bot2', name: 'Bot HTTP', description: '', kind: 'bot', enabled: true, settings,
    nodes: [node('t', 'trigger.manual'), node('h', 'http.request'), node('ai', 'ai.claude', { prompt: 'Resuma' })], edges: [] } as any);
  store.saveFlow({ id: 'f1', name: 'Fluxo', description: '', kind: 'flow', enabled: false, settings, nodes: [node('t', 'trigger.manual')], edges: [] } as any);
  v1.close();

  const r = migrateV1toV2(join(dir, 'v1.db'), join(dir, 'v2.db'));
  const v2 = new DatabaseSync(join(dir, 'v2.db'), { readOnly: true });
  const q = (sql: string, ...p: any[]) => v2.prepare(sql).all(...p) as any[];

  // Inbox note becomes the system list; the group note becomes a list; neither remains a note.
  assert.deepEqual(q(`SELECT name FROM lists ORDER BY ord`).map((x) => x.name), ['Inbox', 'Compras']);
  assert.deepEqual(q(`SELECT title FROM notes`).map((x) => x.title), ['Reunião']);

  const tasks = Object.fromEntries(q(`SELECT * FROM tasks`).map((t) => [t.title, t]));
  assert.equal(tasks['Pai'].priority, 2);
  assert.equal(tasks['Pai'].due_date, '2026-12-05');
  assert.equal(tasks['Filho'].parent_id, tasks['Pai'].id);
  assert.equal(tasks['Feito'].status, 'done');
  assert.ok(tasks['Feito'].completed_at.startsWith('2026-11-30'));
  assert.equal(tasks['Semanal'].rrule, 'FREQ=WEEKLY');
  assert.equal(tasks['Leite'].list_id, q(`SELECT id FROM lists WHERE name='Compras'`)[0].id);
  // A task inside a regular note goes to Inbox, remembers its note and stays in the note as a block.
  assert.equal(tasks['Enviar ata'].list_id, 'list_inbox');
  const note = q(`SELECT * FROM notes`)[0];
  assert.equal(tasks['Enviar ata'].note_id, note.id);
  assert.equal(q(`SELECT ref_id FROM blocks WHERE type='task' AND note_id=?`, note.id)[0].ref_id, tasks['Enviar ata'].id);

  // Reminder is a real entity tied to the task.
  const rem = q(`SELECT * FROM reminders WHERE target_id=?`, tasks['Pai'].id);
  assert.equal(rem.length, 1);

  // Folder tree, tags, wikilinks.
  assert.deepEqual(q(`SELECT name, parent_id IS NOT NULL AS child FROM folders ORDER BY name`).map((f) => `${f.name}:${f.child}`), ['Projetos:0', 'X:1']);
  assert.equal(q(`SELECT t.name FROM entity_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entity_id=?`, note.id)[0]?.name, 'trabalho');

  // Agents and flows are separate; the bot with an HTTP step falls back to a flow.
  assert.deepEqual(q(`SELECT id, prompt FROM agents`).map((x) => ({ ...x })), [{ id: 'bot1', prompt: 'Olá' }]);
  assert.deepEqual(q(`SELECT id FROM flows ORDER BY id`).map((x) => x.id), ['bot2', 'f1']);
  assert.equal(JSON.parse(q(`SELECT ai FROM agents`)[0].ai).config.prompt, undefined);
  assert.equal(r.mapping.prompts, 2);

  // Every synced row has a seq, and the FTS index has the note.
  assert.equal(q(`SELECT count(*) c FROM tasks WHERE seq = 0`)[0].c, 0);
  assert.equal(q(`SELECT entity_id FROM search_fts WHERE search_fts MATCH 'pauta'`)[0].entity_id, note.id);
});
