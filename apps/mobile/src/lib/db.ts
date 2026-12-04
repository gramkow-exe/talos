// Local SQLite database: the same v2 schema every device runs (MIGRATIONS_V2 from @talos/core)
// plus phone-only bookkeeping tables (outbox, sync_state, uploads).
import * as SQLite from 'expo-sqlite';
import { MIGRATIONS_V2 } from '@talos/core';

export type Row = Record<string, any>;
type Param = string | number | null;

const LOCAL_MIGRATIONS: string[] = [
  `
  CREATE TABLE outbox (
    mid TEXT PRIMARY KEY,
    "table" TEXT NOT NULL,
    id TEXT NOT NULL,
    op TEXT NOT NULL,
    fields TEXT,
    hlc TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_outbox_row ON outbox("table", id);
  CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE uploads (
    attachment_id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT NOT NULL,
    sha256 TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  `,
];

let _db: SQLite.SQLiteDatabase | null = null;

export function db(): SQLite.SQLiteDatabase {
  if (_db) return _db;
  const d = SQLite.openDatabaseSync('talos.db');
  d.execSync('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  migrate(d);
  _db = d;
  return d;
}

function migrate(d: SQLite.SQLiteDatabase) {
  d.execSync('CREATE TABLE IF NOT EXISTS _schema (name TEXT PRIMARY KEY, version INTEGER NOT NULL, applied_at TEXT NOT NULL)');
  for (const [name, list] of [['core', MIGRATIONS_V2], ['local', LOCAL_MIGRATIONS]] as const) {
    const cur = (d.getFirstSync<Row>('SELECT version FROM _schema WHERE name = ?', name))?.version ?? 0;
    for (let i = cur; i < list.length; i++) {
      d.withTransactionSync(() => {
        d.execSync(list[i]);
        d.runSync('INSERT INTO _schema (name, version, applied_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version, applied_at = excluded.applied_at', name, i + 1, new Date().toISOString());
      });
    }
  }
}

export const all = <T = Row>(sql: string, ...params: Param[]): T[] => db().getAllSync<T>(sql, ...params);
export const one = <T = Row>(sql: string, ...params: Param[]): T | null => db().getFirstSync<T>(sql, ...params) ?? null;
export const run = (sql: string, ...params: Param[]) => db().runSync(sql, ...params);
export const tx = (fn: () => void) => db().withTransactionSync(fn);

const colsCache = new Map<string, Set<string>>();
export function columns(table: string): Set<string> {
  let c = colsCache.get(table);
  if (!c) {
    c = new Set(all<{ name: string }>(`PRAGMA table_info(${table})`).map((r) => r.name));
    colsCache.set(table, c);
  }
  return c;
}

export function getState(key: string): string | null {
  return one<{ value: string }>('SELECT value FROM sync_state WHERE key = ?', key)?.value ?? null;
}
export function setState(key: string, value: string | null) {
  if (value === null) run('DELETE FROM sync_state WHERE key = ?', key);
  else run('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

/** Wipes every local row (used when unpairing). */
export function resetDatabase() {
  const d = db();
  d.closeSync();
  _db = null;
  colsCache.clear();
  SQLite.deleteDatabaseSync('talos.db');
}
