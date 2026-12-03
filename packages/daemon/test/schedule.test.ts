import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDue } from '../src/triggers/schedule.ts';

const d = (s: string) => new Date(s);

test('fires on time when tick passes an occurrence', () => {
  const r = computeDue('0 9 * * *', 'UTC', d('2026-12-01T08:59:50Z'), d('2026-12-01T09:00:05Z'));
  assert.equal(r.length, 1);
  assert.equal(r[0].catchUp, false);
});

test('Mac off for 3 days, hourly cron → run_once fires exactly one catch-up run', () => {
  const r = computeDue('0 * * * *', 'UTC', d('2026-12-01T10:00:30Z'), d('2026-12-04T10:30:00Z'), 'run_once', 24 * 7);
  assert.equal(r.length, 1);
  assert.equal(r[0].catchUp, true);
  assert.equal(r[0].at.toISOString(), '2026-12-04T10:00:00.000Z');
});

test('run_all respects the catch-up window', () => {
  const r = computeDue('0 * * * *', 'UTC', d('2026-12-01T00:00:30Z'), d('2026-12-01T05:30:00Z'), 'run_all', 3);
  assert.deepEqual(r.map((x) => x.at.toISOString()), ['2026-12-01T03:00:00.000Z', '2026-12-01T04:00:00.000Z', '2026-12-01T05:00:00.000Z']);
  assert.ok(r.every((x) => x.catchUp));
});

test('skip ignores missed occurrences', () => {
  assert.equal(computeDue('0 * * * *', 'UTC', d('2026-12-01T00:00:30Z'), d('2026-12-01T05:30:00Z'), 'skip').length, 0);
});

test('missed occurrence outside the window is dropped', () => {
  assert.equal(computeDue('0 9 * * *', 'UTC', d('2026-11-01T10:00:00Z'), d('2026-12-01T08:00:00Z'), 'run_once', 1).length, 0);
});
