// Offline-first writes: a mutation is applied to the local SQLite immediately (fields, per-field clocks,
// updated_at = HLC, deleted_at for deletes) and queued in the outbox for the next push.
import { Clock, uuidv7, SYNCED_TABLES, type Mutation } from '@talos/core';
import { all, columns, getState, one, run, setState, tx, type Row } from './db';
import { bump } from './store';

const MANAGED = new Set(['id', 'seq', 'clocks', 'updated_at']);
let _clock: Clock | null = null;
let writeHook: (() => void) | null = null;

/** Called after every local write (the sync engine schedules a push). */
export function setWriteHook(fn: (() => void) | null) { writeHook = fn; }

export function nodeId(): string {
  let id = getState('nodeId');
  if (!id) { id = uuidv7(); setState('nodeId', id); }
  return id;
}

export function clock(): Clock {
  if (_clock) return _clock;
  const c = new Clock(nodeId());
  const last = getState('lastHlc');
  if (last) c.receive(last);
  for (const t of SYNCED_TABLES) {
    const r = one<Row>(`SELECT max(updated_at) AS m FROM ${t}`);
    if (r?.m) c.receive(r.m);
  }
  _clock = c;
  return c;
}
export function resetClock() { _clock = null; }

export const nowIso = () => new Date().toISOString();

function normalize(table: string, fields: Record<string, unknown> | undefined): Row {
  const cols = columns(table);
  const out: Row = {};
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (MANAGED.has(k) || !cols.has(k) || v === undefined) continue;
    out[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return out;
}

const parseClocks = (s: unknown): Row => { try { return JSON.parse(String(s || '{}')); } catch { return {}; } };

function applyOne(m: Mutation, hlc: string): Row | null {
  const cur = one<Row>(`SELECT * FROM ${m.table} WHERE id = ?`, m.id);
  if (m.op === 'delete') {
    if (!cur) return null;
    const clocks = parseClocks(cur.clocks);
    clocks.deleted_at = hlc;
    run(`UPDATE ${m.table} SET deleted_at = ?, clocks = ?, updated_at = ? WHERE id = ?`, nowIso(), JSON.stringify(clocks), hlc, m.id);
    return null;
  }
  const fields = normalize(m.table, m.fields);
  if (!cur) {
    if (!fields.created_at) fields.created_at = nowIso();
    const clocks: Row = {};
    for (const k of Object.keys(fields)) clocks[k] = hlc;
    const row: Row = { ...fields, id: m.id, clocks: JSON.stringify(clocks), updated_at: hlc, seq: 0 };
    const keys = Object.keys(row);
    run(`INSERT INTO ${m.table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k] ?? null));
    return fields;
  }
  delete fields.created_at;
  const clocks = parseClocks(cur.clocks);
  for (const k of Object.keys(fields)) clocks[k] = hlc;
  const set: Row = { ...fields, clocks: JSON.stringify(clocks), updated_at: hlc };
  if (cur.deleted_at) set.deleted_at = null;
  const keys = Object.keys(set);
  run(`UPDATE ${m.table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => set[k] ?? null), m.id);
  return fields;
}

/** Applies mutations locally and queues them for the Mac. */
export function applyLocal(ms: Mutation[]) {
  if (!ms.length) return;
  const c = clock();
  const tables = new Set<string>();
  let last = '';
  tx(() => {
    for (const m of ms) {
      const hlc = c.tick();
      last = hlc;
      const sent = applyOne(m, hlc);
      if (m.op === 'upsert' && !sent) continue;
      run('INSERT INTO outbox (mid, "table", id, op, fields, hlc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        m.mid || uuidv7(), m.table, m.id, m.op, m.op === 'delete' ? null : JSON.stringify(sent), hlc, nowIso());
      tables.add(m.table);
    }
    setState('lastHlc', last);
  });
  bump(tables);
  writeHook?.();
}

export const pendingCount = () => one<{ n: number }>('SELECT count(*) AS n FROM outbox')?.n ?? 0;

/** Fields of a row that still have unsynced local changes ('*' = pending delete). */
export function pendingFields(table: string, id: string): Set<string> {
  const out = new Set<string>();
  for (const r of all<Row>('SELECT op, fields FROM outbox WHERE "table" = ? AND id = ?', table, id)) {
    if (r.op === 'delete') { out.add('deleted_at'); continue; }
    for (const k of Object.keys(parseClocks(r.fields))) out.add(k);
  }
  return out;
}
