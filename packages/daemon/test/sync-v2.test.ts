import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Clock, uuidv7, type Mutation } from '@talos/core';
import { openDbV2 } from '../src/v2/db.ts';
import { DataRepo } from '../src/v2/repo.ts';
import { push, pull } from '../src/v2/sync.ts';

const fresh = () => {
  const db = openDbV2(join(mkdtempSync(join(tmpdir(), 'talos-v2-')), 'v2.db'));
  return new DataRepo(db);
};
const list = (repo: DataRepo) => repo.insert('lists', { id: 'inbox', name: 'Inbox', ord: 'V', system_key: 'inbox' });

test('local writes bump seq; pull returns changes in order, with tombstones', () => {
  const repo = fresh();
  list(repo);
  repo.insert('tasks', { id: 't1', list_id: 'inbox', title: 'A', ord: 'V' });
  repo.upsert('tasks', 't1', { title: 'A2' });
  repo.remove('tasks', 't1');
  const p = pull(repo, 0);
  assert.equal(p.changes.length, 2); // list + latest state of task
  assert.equal(p.changes[1].row.title, 'A2');
  assert.ok(p.changes[1].row.deleted_at);
  assert.equal(p.seq, repo.currentSeq());
  assert.equal(pull(repo, p.seq).changes.length, 0);
});

test('pull paginates across tables without skipping rows', () => {
  const repo = fresh();
  list(repo);
  for (let i = 0; i < 25; i++) {
    repo.insert('tasks', { id: `t${i}`, list_id: 'inbox', title: `T${i}`, ord: 'V' });
    repo.insert('tags', { id: `g${i}`, name: `g${i}` });
  }
  const seen = new Set<string>();
  let since = 0, pages = 0;
  for (;;) {
    const p = pull(repo, since, 7);
    for (const c of p.changes) seen.add(`${c.table}:${c.row.id}`);
    since = p.seq; pages++;
    if (!p.more) break;
  }
  assert.equal(seen.size, 51);
  assert.ok(pages >= 8);
});

test('push is idempotent and merges concurrent edits per field (LWW by HLC)', () => {
  const repo = fresh();
  list(repo);
  repo.insert('tasks', { id: 't1', list_id: 'inbox', title: 'Orig', ord: 'V', priority: 0 });
  // Phone edits the title offline with a clock from "the past"…
  let t = Date.now() - 60_000;
  const phone = new Clock('phone', () => t);
  const m1: Mutation = { mid: uuidv7(), table: 'tasks', id: 't1', op: 'upsert', fields: { title: 'Do celular' }, hlc: phone.tick() };
  // …meanwhile the Mac changes priority (newer clock) — both must survive.
  repo.upsert('tasks', 't1', { priority: 2 });
  const r = push(repo, 'dev1', [m1]);
  assert.deepEqual(r.applied, [m1.mid]);
  let row = repo.get('tasks', 't1')!;
  assert.equal(row.priority, 2);
  // Title clock on the Mac (from the insert) is newer than the phone's past clock → Mac keeps "Orig".
  assert.equal(row.title, 'Orig');
  // A newer phone edit wins for that field only.
  t = Date.now() + 1000;
  const m2: Mutation = { mid: uuidv7(), table: 'tasks', id: 't1', op: 'upsert', fields: { title: 'Novo' }, hlc: phone.tick() };
  push(repo, 'dev1', [m2]);
  push(repo, 'dev1', [m2]); // retry: skipped
  row = repo.get('tasks', 't1')!;
  assert.equal(row.title, 'Novo');
  assert.equal(row.priority, 2);
  assert.equal(push(repo, 'dev1', [m2]).skipped.length, 1);
});

test('push validates tables, columns and required fields atomically', () => {
  const repo = fresh();
  const c = new Clock('p');
  assert.throws(() => push(repo, 'd', [{ mid: '1', table: 'runs', id: 'x', op: 'upsert', fields: {}, hlc: c.tick() }]), /não sincronizável/);
  assert.throws(() => push(repo, 'd', [{ mid: '2', table: 'tasks', id: 'x', op: 'upsert', fields: { nope: 1 }, hlc: c.tick() }]), /não existe/);
  assert.throws(() => push(repo, 'd', [
    { mid: '3', table: 'tags', id: 'ok', op: 'upsert', fields: { name: 'ok' }, hlc: c.tick() },
    { mid: '4', table: 'tasks', id: 'x', op: 'upsert', fields: { title: 'sem lista' }, hlc: c.tick() },
  ]), /obrigatório/);
  assert.equal(repo.get('tags', 'ok'), null); // rolled back
});

test('delete then newer upsert revives; older upsert does not', () => {
  const repo = fresh();
  repo.insert('tags', { id: 'g', name: 'x' });
  const c = new Clock('p', () => Date.now() - 10_000);
  const old = c.tick();
  repo.remove('tags', 'g');
  push(repo, 'd', [{ mid: 'a', table: 'tags', id: 'g', op: 'upsert', fields: { name: 'y' }, hlc: old }]);
  assert.equal(repo.get('tags', 'g'), null);
  const c2 = new Clock('p', () => Date.now() + 10_000);
  push(repo, 'd', [{ mid: 'b', table: 'tags', id: 'g', op: 'upsert', fields: { name: 'z' }, hlc: c2.tick() }]);
  assert.equal(repo.get('tags', 'g')!.name, 'z');
});
