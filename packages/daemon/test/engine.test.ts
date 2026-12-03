import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'talos-test-'));
process.env.TALOS_DATA_DIR = dir;
process.env.TALOS_LOG_DIR = dir;

let Store: any, openDb: any, Engine: any, render: any, bus: any;
before(async () => {
  ({ Store } = await import('../src/store.ts'));
  ({ openDb } = await import('../src/db.ts'));
  ({ Engine } = await import('../src/engine/engine.ts'));
  ({ render } = await import('../src/template.ts'));
  ({ bus } = await import('../src/events.ts'));
});

const fresh = () => new Store(openDb(join(dir, `db-${Math.random()}.db`)));
const node = (id: string, type: string, config: any = {}, name = id) => ({ id, type, name, position: { x: 0, y: 0 }, config });
const edge = (from: string, to: string, fromPort = 'out') => ({ id: `${from}-${fromPort}-${to}`, from, fromPort, to });

test('templates resolve raw values and interpolate strings', () => {
  const scope = { input: { n: 3, list: [1, 2] }, steps: { 'Meu passo': { text: 'oi' } } };
  assert.deepEqual(render('{{input.list}}', scope), [1, 2]);
  assert.equal(render('n={{input.n}} / {{steps.Meu passo.text}}', scope), 'n=3 / oi');
  assert.equal(render('{{input.missing || "padrão"}}', scope), 'padrão');
});

test('if branches, skipped branch, merge join and code', async () => {
  const store = fresh();
  const flow = store.saveFlow({
    name: 'branch', nodes: [
      node('t', 'trigger.manual'),
      node('if', 'logic.if', { condition: 'trigger.n > 5' }),
      node('big', 'logic.code', { code: 'return { size: "grande" }' }),
      node('small', 'logic.code', { code: 'return { size: "pequeno" }' }),
      node('m', 'logic.merge'),
      node('end', 'logic.code', { code: 'return { result: input.size ?? Object.values(input)[0].size }' }),
    ],
    edges: [edge('t', 'if'), edge('if', 'big', 'true'), edge('if', 'small', 'false'), edge('big', 'm'), edge('small', 'm'), edge('m', 'end')],
  });
  const engine = new Engine(store);
  const run = engine.trigger(flow, { nodeId: 't', type: 'manual', payload: { n: 10 } });
  const done = await engine.waitFor(run.id);
  assert.equal(done.status, 'success', done.error);
  assert.deepEqual(done.output, { result: 'grande' });
  const steps = store.listSteps(run.id).map((s: any) => s.nodeId);
  assert.ok(!steps.includes('small'));
});

test('loop runs body per item and collects results', async () => {
  const store = fresh();
  const flow = store.saveFlow({
    name: 'loop', nodes: [
      node('t', 'trigger.manual'),
      node('loop', 'logic.loop', { items: '{{trigger.items}}' }),
      node('double', 'logic.code', { code: 'return item * 2' }),
      node('sum', 'logic.code', { code: 'return input.items.reduce((a, b) => a + b, 0)' }),
    ],
    edges: [edge('t', 'loop'), edge('loop', 'double', 'each'), edge('loop', 'sum', 'done')],
  });
  const engine = new Engine(store);
  const run = engine.trigger(flow, { nodeId: 't', type: 'manual', payload: { items: [1, 2, 3] } });
  const done = await engine.waitFor(run.id);
  assert.equal(done.status, 'success', done.error);
  assert.equal(done.output, 12);
});

test('retry then continueOnError', async () => {
  const store = fresh();
  const flow = store.saveFlow({
    name: 'retry', settings: { retry: { max: 1, backoffSec: 0.01 } } as any,
    nodes: [node('t', 'trigger.manual'), node('boom', 'logic.code', { code: 'throw new Error("falhou")', continueOnError: true }), node('after', 'logic.code', { code: 'return { got: input.error }' })],
    edges: [edge('t', 'boom'), edge('boom', 'after')],
  });
  const engine = new Engine(store);
  const run = engine.trigger(flow, { nodeId: 't', type: 'manual', payload: {} });
  const done = await engine.waitFor(run.id);
  assert.equal(done.status, 'success');
  assert.deepEqual(done.output, { got: 'falhou' });
  assert.equal(store.listSteps(run.id).filter((s: any) => s.nodeId === 'boom').length, 2);
});

test('approval pauses the run and resumes on response; survives daemon restart', async () => {
  const store = fresh();
  const flow = store.saveFlow({
    name: 'approval', nodes: [
      node('t', 'trigger.manual'),
      node('prep', 'logic.code', { code: 'globalThis.count = (globalThis.count ?? 0) + 1; return { text: "deploy?" }' }),
      node('ap', 'human.approval', { title: 'Ok?', message: '{{input.text}}' }),
      node('yes', 'logic.code', { code: 'return "aprovado"' }),
      node('no', 'logic.code', { code: 'return "rejeitado"' }),
    ],
    edges: [edge('t', 'prep'), edge('prep', 'ap'), edge('ap', 'yes', 'approved'), edge('ap', 'no', 'rejected')],
  });
  // Engine #1 runs until the approval, then "dies".
  const e1 = new Engine(store);
  const requested = new Promise<any>((res) => { const off = bus.subscribe((e: any) => { if (e.type === 'approval.requested') { off(); res(e.approval); } }); });
  const run = e1.trigger(flow, { nodeId: 't', type: 'manual', payload: {} });
  const ap = await requested;
  assert.equal(ap.message, 'deploy?');
  assert.equal(store.getRun(run.id).status, 'waiting');

  // Engine #2 = daemon restarted: recovers the run, replays completed steps, waits again.
  const e2 = new Engine(store);
  const again = new Promise<any>((res) => { const off = bus.subscribe((e: any) => { if (e.type === 'approval.requested') { off(); res(e.approval); } }); });
  e2.recoverOnBoot();
  const ap2 = await again;
  assert.equal(ap2.id, ap.id, 'same approval reused after restart');
  e2.respond(ap.id, { approved: true });
  const done = await e2.waitFor(run.id);
  assert.equal(done.status, 'success', done.error);
  assert.equal(done.output, 'aprovado');
  const prepSteps = store.listSteps(run.id).filter((s: any) => s.nodeId === 'prep');
  assert.equal(prepSteps.length, 1, 'completed step replayed, not re-executed');
});

test('cancel stops a running flow', async () => {
  const store = fresh();
  const flow = store.saveFlow({
    name: 'cancel', nodes: [node('t', 'trigger.manual'), node('w', 'logic.wait', { seconds: 30 })], edges: [edge('t', 'w')],
  });
  const engine = new Engine(store);
  const run = engine.trigger(flow, { nodeId: 't', type: 'manual', payload: {} });
  await new Promise((r) => setTimeout(r, 100));
  engine.cancel(run.id);
  const done = await engine.waitFor(run.id);
  assert.equal(done.status, 'cancelled');
});
