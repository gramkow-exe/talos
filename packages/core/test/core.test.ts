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
