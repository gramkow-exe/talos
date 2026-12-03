// Opens (and migrates) a v2 database.
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS_V2, SERVER_MIGRATIONS_V2 } from '@talos/core';

export function openDbV2(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS _schema (name TEXT PRIMARY KEY, version INTEGER NOT NULL, applied_at TEXT NOT NULL)');
  for (const [name, list] of [['core', MIGRATIONS_V2], ['server', SERVER_MIGRATIONS_V2]] as const) {
    const cur = (db.prepare('SELECT version FROM _schema WHERE name = ?').get(name) as any)?.version ?? 0;
    for (let i = cur; i < list.length; i++) {
      db.exec('BEGIN');
      try {
        db.exec(list[i]);
        db.prepare('INSERT INTO _schema (name, version, applied_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version, applied_at = excluded.applied_at')
          .run(name, i + 1, new Date().toISOString());
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  }
  return db;
}

export const isV2 = (db: DatabaseSync) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='_schema'`).get();
