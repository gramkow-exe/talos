import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awakeTimeout } from '../src/power.ts';

test('awakeTimeout aborts with TimeoutError after awake time', async () => {
  const t0 = Date.now();
  const { signal } = awakeTimeout(120, 20);
  await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
  assert.equal((signal.reason as DOMException).name, 'TimeoutError');
  assert.ok(Date.now() - t0 >= 100);
});

test('awakeTimeout: a suspended stretch counts as one tick, not its wall time', async () => {
  const { signal, dispose } = awakeTimeout(300, 20);
  // Block the event loop for 400ms (stands in for the process being frozen by sleep).
  const end = Date.now() + 400; while (Date.now() < end) { /* frozen */ }
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(signal.aborted, false, 'sleep time must not count');
  dispose();
});
