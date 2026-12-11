import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyBetween, keysBetween, Clock, decodeHlc, uuidv7, joinId, markdownToBlocks, agentShape, compileAgent, legacyRepeatToRrule } from '../src/index.ts';

test('keyBetween keeps strict order under many inserts', () => {
  let keys = keysBetween(null, null, 5);
  for (let i = 0; i < 2000; i++) {
    const at = (i * 7919) % (keys.length + 1);
    const k = keyBetween(keys[at - 1] ?? null, keys[at] ?? null);
    keys.splice(at, 0, k);
  }
  const sorted = [...keys].sort();
  assert.deepEqual(keys, sorted);
  assert.equal(new Set(keys).size, keys.length);
});

test('keyBetween edge cases', () => {
  for (const [a, b] of [[null, '1'], [null, '01'], ['z', null], ['zz', null], ['a', 'b'], ['a', 'a1'], ['0V', '1']] as const) {
    const k = keyBetween(a, b);
    if (a) assert.ok(k > a, `${k} > ${a}`);
    if (b) assert.ok(k < b, `${k} < ${b}`);
  }
});

test('keyBetween appending at the end stays short', () => {
  let last: string | null = null;
  for (let i = 0; i < 500; i++) { const k = keyBetween(last, null); if (last) assert.ok(k > last); last = k; }
  assert.ok(last!.length < 100, `ord cresceu para ${last!.length} chars`);
  assert.equal(keyBetween('zzz', null).length, 4);
});

test('HLC is monotonic and merges remote clocks', () => {
  let t = 1000;
  const a = new Clock('a', () => t), b = new Clock('b', () => t);
  const x1 = a.tick(), x2 = a.tick();
  assert.ok(x2 > x1);
  t = 500; // clock skew backwards
  b.receive(x2);
  const y = b.tick();
  assert.ok(y > x2);
  assert.equal(decodeHlc(y).node, 'b');
});

test('ids', () => {
  const a = uuidv7(1), b = uuidv7(2);
  assert.ok(a < b);
  assert.match(a, /^[0-9a-f-]{36}$/);
  assert.equal(joinId('x', 'y'), joinId('x', 'y'));
  assert.notEqual(joinId('x', 'y'), joinId('xy', ''));
});

test('markdownToBlocks: headings, nested lists, tasks, code', () => {
  const md = `# PCP\n\n- [ ] Serviços ^t-ee23dc\n  - [x] sub ✅ 2026-12-03 ^t-111111\n\n## 02/12\n- Reuniao\n\t- Entrada de nota\n\ntexto\nmais\n\n\`\`\`js\nx()\n\`\`\``;
  const { blocks, tasks } = markdownToBlocks(md, { title: 'PCP' });
  assert.deepEqual(blocks.map((b) => b.type), ['task', 'task', 'heading', 'bullet', 'bullet', 'paragraph', 'code']);
  assert.equal(tasks[0].taskId, 't-ee23dc');
  assert.equal(blocks[1].parentId, blocks[0].id);
  assert.equal(blocks[4].parentId, blocks[3].id);
  assert.equal(blocks[5].content.text, 'texto\nmais');
});

test('agentShape and compileAgent', () => {
  const n = (id: string, type: string) => ({ id, type, name: id, position: { x: 0, y: 0 }, config: {} });
  const shape = agentShape([n('t', 'trigger.schedule'), n('ai', 'ai.claude'), n('r', 'human.result')]);
  assert.ok(shape);
  assert.equal(agentShape([n('t', 'trigger.schedule'), n('h', 'http.request'), n('ai', 'ai.claude')]), null);
  const g = compileAgent({ id: 'a', name: 'a', description: '', enabled: true, prompt: 'P', settings: {}, ...shape! });
  assert.equal(g.edges.length, 2);
  assert.equal(g.nodes.find((x) => x.id === 'ai')!.config.prompt, 'P');
});

test('legacy repeat → rrule', () => {
  assert.equal(legacyRepeatToRrule('weekdays'), 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
  assert.equal(legacyRepeatToRrule('0 9 * * 1'), 'CRON:0 9 * * 1');
  assert.equal(legacyRepeatToRrule(null), null);
});

import { nextDate, toggleTask, blocksToMarkdown as b2m } from '../src/index.ts';

test('rrule nextDate', () => {
  assert.equal(nextDate('FREQ=DAILY', '2026-12-03'), '2026-12-04');
  assert.equal(nextDate('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '2026-12-04'), '2026-12-07'); // Fri → Mon
  assert.equal(nextDate('FREQ=MONTHLY', '2026-01-31'), '2026-02-28');
  assert.equal(nextDate('FREQ=MONTHLY', '2026-01-31', '2026-02-28'), '2026-03-31');
  assert.equal(nextDate('FREQ=WEEKLY;INTERVAL=2', '2026-12-01'), '2026-12-15');
  assert.equal(nextDate('FREQ=DAILY', '2026-12-01', '2026-12-10'), '2026-12-11');
  assert.equal(nextDate('FREQ=DAILY;COUNT=2', '2026-12-01', '2026-12-02'), null);
  assert.equal(nextDate('CRON:0 9 * * *', '2026-12-01'), null);
});

test('toggleTask creates next occurrence with shifted reminder', () => {
  const task: any = { id: 't1', list_id: 'l', parent_id: null, note_id: null, title: 'Pagar', description: '', status: 'todo', priority: 1, due_date: '2026-12-05', due_time: null, start_at: null, end_at: null, rrule: 'FREQ=MONTHLY', is_habit: 0, habit_target: null, completed_at: null, ord: 'V' };
  const rem: any = { id: 'r1', target_type: 'task', target_id: 't1', title: 'Pagar', body: '', remind_at: '2026-12-05T12:00:00.000Z', rrule: null, status: 'pending' };
  const m = toggleTask(task, true, { now: new Date('2026-12-05T13:00:00Z'), reminders: [rem] });
  assert.equal(m[0].fields!.status, 'done');
  assert.equal(m[1].fields!.status, 'done');
  const next = m.find((x) => x.table === 'tasks' && x.id !== 't1')!;
  assert.equal(next.fields!.due_date, '2027-01-05');
  assert.ok(String(next.fields!.ord) > 'V');
  const nr = m.find((x) => x.table === 'reminders' && x.id !== 'r1')!;
  assert.equal(nr.fields!.remind_at, '2027-01-05T12:00:00.000Z');
  assert.equal(nr.fields!.target_id, next.id);
});

test('blocksToMarkdown round trip', () => {
  const md = '## Dia\n\n- a\n  - b\n- [ ] tarefa\n\ntexto\n';
  const { blocks } = markdownToBlocks(md);
  assert.equal(b2m(blocks), '## Dia\n\n- a\n  - b\n- [ ] \n\ntexto\n');
  const md2 = '# A\n\np1\n\np2\n\n- x\n\n```js\nc()\n```\n';
  assert.equal(b2m(markdownToBlocks(md2).blocks), md2);
});
