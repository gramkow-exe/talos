// Every write to a synced table goes through here: it stamps HLC clocks per field, bumps the
// server change counter (`seq`) and publishes `data.changed`, so phones can pull exactly what changed.
import type { DatabaseSync } from 'node:sqlite';
import { Clock, SYNCED_TABLES, keysBetween, uuidv7, type Mutation } from '@talos/core';
import { bus } from '../events.ts';

type Row = Record<string, any>;
const MANAGED = new Set(['id', 'seq', 'clocks', 'updated_at']);
const SYNCED = new Set<string>(SYNCED_TABLES);

export class SyncError extends Error { status = 400; }

export interface ApplyResult { table: string; id: string; applied: string[]; created: boolean }

export class DataRepo {
  readonly db: DatabaseSync;
  readonly clock: Clock;
  private cols = new Map<string, Map<string, { notnull: boolean; dflt: unknown }>>();
  private pending = new Map<string, Set<string>>();
  private depth = 0;

  constructor(db: DatabaseSync, node = 'mac') {
    this.db = db;
    this.clock = new Clock(node);
    // Never hand out a clock older than what is already stored (e.g. after a restore).
    for (const t of SYNCED_TABLES) {
      const r = db.prepare(`SELECT max(updated_at) AS m FROM ${t}`).get() as Row;
      if (r?.m) this.clock.receive(r.m);
    }
  }

  columns(table: string) {
    let c = this.cols.get(table);
    if (!c) {
      c = new Map();
      for (const r of this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]) c.set(r.name, { notnull: !!r.notnull && r.dflt_value === null && !r.pk, dflt: r.dflt_value });
      if (!c.size) throw new SyncError(`tabela desconhecida: ${table}`);
      this.cols.set(table, c);
    }
    return c;
  }

  private assertSynced(table: string) { if (!SYNCED.has(table)) throw new SyncError(`tabela não sincronizável: ${table}`); }

  /** Runs `fn` in a transaction; `data.changed` events are published once at the end. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) { this.depth++; try { return fn(); } finally { this.depth--; } }
    this.depth = 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      this.depth = 0;
      this.flush();
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.depth = 0;
      this.pending.clear();
      throw e;
    }
  }

  private flush() {
    if (!this.pending.size) return;
    const seq = this.currentSeq();
    for (const [table, ids] of this.pending) bus.publish({ type: 'data.changed', table, ids: [...ids], seq });
    this.pending.clear();
  }

  currentSeq(): number { return Number((this.db.prepare(`SELECT value FROM meta WHERE key = 'seq'`).get() as Row)?.value ?? 0); }
  private nextSeq(): number {
    const n = this.currentSeq() + 1;
    this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'seq'`).run(String(n));
    return n;
  }

  get(table: string, id: string, includeDeleted = false): Row | null {
    const r = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
    if (!r || (!includeDeleted && r.deleted_at)) return null;
    return { ...r };
  }

  /** Local change made on the Mac. */
  upsert(table: string, id: string, fields: Row): Row {
    return this.tx(() => { this.apply({ mid: '', table, id, op: 'upsert', fields, hlc: this.clock.tick() }); return this.get(table, id, true)!; });
  }
  insert(table: string, fields: Row & { id: string }): Row { const { id, ...rest } = fields; return this.upsert(table, id, rest); }
  remove(table: string, id: string) { this.tx(() => this.apply({ mid: '', table, id, op: 'delete', hlc: this.clock.tick() })); }

  /**
   * Applies one mutation with per-field last-writer-wins. Remote mutations (from phones) carry
   * their own HLC; a field is only overwritten when the incoming clock is newer than the stored one.
   */
  apply(m: Mutation): ApplyResult {
    this.assertSynced(m.table);
    if (!m.id || typeof m.id !== 'string') throw new SyncError('mutação sem id');
    if (!m.hlc) throw new SyncError('mutação sem hlc');
    this.clock.receive(m.hlc);
    const cols = this.columns(m.table);
    const fields: Row = {};
    if (m.op === 'delete') fields.deleted_at = new Date().toISOString();
    else {
      for (const [k, v] of Object.entries(m.fields ?? {})) {
        if (MANAGED.has(k)) continue;
        if (!cols.has(k)) throw new SyncError(`${m.table}.${k} não existe`);
        fields[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 1 : 0) : v;
      }
    }
    const cur = this.db.prepare(`SELECT * FROM ${m.table} WHERE id = ?`).get(m.id) as Row | undefined;
    const result: ApplyResult = { table: m.table, id: m.id, applied: [], created: !cur };

    if (!cur) {
      if (m.op === 'delete') return result; // never existed here: nothing to delete
      const row: Row = { ...fields, id: m.id };
      if (!row.created_at) row.created_at = new Date().toISOString();
      for (const [c, info] of cols) if (info.notnull && row[c] === undefined && !MANAGED.has(c) && c !== 'id') throw new SyncError(`${m.table}.${c} é obrigatório`);
      const clocks: Row = {};
      for (const k of Object.keys(fields)) clocks[k] = m.hlc;
      row.clocks = JSON.stringify(clocks);
      row.updated_at = m.hlc;
      row.seq = this.nextSeq();
      const keys = Object.keys(row);
      this.db.prepare(`INSERT INTO ${m.table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k] ?? null));
      result.applied = Object.keys(fields);
    } else {
      const clocks: Row = JSON.parse(cur.clocks || '{}');
      const set: Row = {};
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'created_at') continue;
        const stored = clocks[k] ?? cur.updated_at ?? '';
        if (m.hlc > stored) { set[k] = v; clocks[k] = m.hlc; }
      }
      // Re-creating (upsert) a tombstoned row with a newer clock revives it.
      if (m.op === 'upsert' && cur.deleted_at && m.hlc > (clocks.deleted_at ?? cur.updated_at)) { set.deleted_at = null; clocks.deleted_at = m.hlc; }
      if (!Object.keys(set).length) return result;
      const updatedAt = m.hlc > cur.updated_at ? m.hlc : cur.updated_at;
      const all: Row = { ...set, clocks: JSON.stringify(clocks), updated_at: updatedAt, seq: this.nextSeq() };
      const keys = Object.keys(all);
      this.db.prepare(`UPDATE ${m.table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => all[k] ?? null), m.id);
      result.applied = Object.keys(set);
    }
    let ids = this.pending.get(m.table);
    if (!ids) { ids = new Set(); this.pending.set(m.table, ids); }
    ids.add(m.id);
    return result;
  }

  /** Applies a batch of local mutations (e.g. from core domain helpers) atomically. */
  applyLocal(ms: Mutation[]): ApplyResult[] {
    return this.tx(() => ms.map((m) => this.apply({ ...m, hlc: this.clock.tick() })));
  }

  /**
   * An old keyBetween bug doubled the `ord` key on every append at the end of a list (17 MB keys,
   * uploads too big to save). Re-keys every sibling group holding an oversized key, keeping the order.
   */
  repairLongOrds(maxLen = 200): number {
    const GROUPS: Record<string, string[]> = { tasks: ['list_id', 'parent_id'], blocks: ['note_id', 'parent_id'], lists: ['folder_id'], folders: ['parent_id'], favorites: [], saved_views: [] };
    const ms: Mutation[] = [];
    for (const [table, by] of Object.entries(GROUPS)) {
      if (!SYNCED.has(table) || !this.columns(table).has('ord')) continue;
      const bad = this.db.prepare(`SELECT DISTINCT ${by.length ? by.join(', ') : '1 AS one'} FROM ${table} WHERE length(ord) > ?`).all(maxLen) as Row[];
      for (const g of bad) {
        const where = by.length ? by.map((c) => `${c} IS ?`).join(' AND ') : '1';
        const sibs = this.db.prepare(`SELECT id, ord FROM ${table} WHERE ${where} ORDER BY ord, id`).all(...by.map((c) => g[c] ?? null)) as Row[];
        const keys = keysBetween(null, null, sibs.length);
        sibs.forEach((r, i) => { if (r.ord !== keys[i]) ms.push({ mid: uuidv7(), table, id: r.id, op: 'upsert', fields: { ord: keys[i] } }); });
      }
    }
    if (ms.length) this.applyLocal(ms);
    return ms.length;
  }
}
