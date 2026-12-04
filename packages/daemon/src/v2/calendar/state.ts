// Mac-only bookkeeping for calendar sync (never replicated to phones). Created by an idempotent
// migration owned by this module (`_schema` name 'calendar'), so packages/core stays untouched.
import type { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `
  CREATE TABLE IF NOT EXISTS calendar_sync_state (
    event_id TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT,
    local_id TEXT,
    etag TEXT,
    upstream_updated TEXT,
    synced_hlc TEXT NOT NULL,
    recurring INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_calendar_sync_state_cal ON calendar_sync_state(calendar_id);
  CREATE TABLE IF NOT EXISTS calendar_remote (
    calendar_id TEXT PRIMARY KEY,
    sync_token TEXT,
    full_sync_at TEXT,
    last_sync_at TEXT,
    last_error TEXT
  );
  CREATE TABLE IF NOT EXISTS calendar_accounts (
    provider TEXT NOT NULL,
    account TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'connected',
    info TEXT NOT NULL DEFAULT '',
    connected_at TEXT NOT NULL,
    last_sync_at TEXT,
    last_error TEXT,
    PRIMARY KEY (provider, account)
  );
  `,
];

export function migrateCalendarSchema(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS _schema (name TEXT PRIMARY KEY, version INTEGER NOT NULL, applied_at TEXT NOT NULL)');
  const cur = (db.prepare(`SELECT version FROM _schema WHERE name = 'calendar'`).get() as any)?.version ?? 0;
  for (let i = cur; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.prepare(`INSERT INTO _schema (name, version, applied_at) VALUES ('calendar', ?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version, applied_at = excluded.applied_at`)
        .run(i + 1, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}

export interface SyncState {
  event_id: string; calendar_id: string; provider: string; external_id: string | null; local_id: string | null;
  etag: string | null; upstream_updated: string | null; synced_hlc: string; recurring: number; last_error: string | null; updated_at: string;
}

export interface Account { provider: string; account: string; status: string; info: string; connected_at: string; last_sync_at: string | null; last_error: string | null }

export class CalendarState {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; migrateCalendarSchema(db); }

  get(eventId: string): SyncState | null { return (this.db.prepare('SELECT * FROM calendar_sync_state WHERE event_id = ?').get(eventId) as any) ?? null; }
  forCalendar(calendarId: string): SyncState[] { return this.db.prepare('SELECT * FROM calendar_sync_state WHERE calendar_id = ?').all(calendarId) as any[]; }
  all(): SyncState[] { return this.db.prepare('SELECT * FROM calendar_sync_state').all() as any[]; }
  set(s: Omit<SyncState, 'updated_at' | 'last_error' | 'recurring' | 'local_id' | 'upstream_updated'> & Partial<SyncState>) {
    this.db.prepare(`INSERT INTO calendar_sync_state (event_id, calendar_id, provider, external_id, local_id, etag, upstream_updated, synced_hlc, recurring, last_error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET calendar_id = excluded.calendar_id, provider = excluded.provider, external_id = excluded.external_id,
        local_id = excluded.local_id, etag = excluded.etag, upstream_updated = excluded.upstream_updated, synced_hlc = excluded.synced_hlc,
        recurring = excluded.recurring, last_error = excluded.last_error, updated_at = excluded.updated_at`)
      .run(s.event_id, s.calendar_id, s.provider, s.external_id ?? null, s.local_id ?? null, s.etag ?? null, s.upstream_updated ?? null,
        s.synced_hlc, s.recurring ?? 0, s.last_error ?? null, new Date().toISOString());
  }
  setError(eventId: string, message: string | null) { this.db.prepare('UPDATE calendar_sync_state SET last_error = ? WHERE event_id = ?').run(message, eventId); }
  delete(eventId: string) { this.db.prepare('DELETE FROM calendar_sync_state WHERE event_id = ?').run(eventId); }
  deleteCalendar(calendarId: string) {
    this.db.prepare('DELETE FROM calendar_sync_state WHERE calendar_id = ?').run(calendarId);
    this.db.prepare('DELETE FROM calendar_remote WHERE calendar_id = ?').run(calendarId);
  }

  remote(calendarId: string): { sync_token: string | null; full_sync_at: string | null; last_sync_at: string | null; last_error: string | null } | null {
    return (this.db.prepare('SELECT * FROM calendar_remote WHERE calendar_id = ?').get(calendarId) as any) ?? null;
  }
  setRemote(calendarId: string, patch: { sync_token?: string | null; full_sync_at?: string | null; last_sync_at?: string | null; last_error?: string | null }) {
    const cur = this.remote(calendarId) ?? { sync_token: null, full_sync_at: null, last_sync_at: null, last_error: null };
    const n = { ...cur, ...patch };
    this.db.prepare(`INSERT INTO calendar_remote (calendar_id, sync_token, full_sync_at, last_sync_at, last_error) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(calendar_id) DO UPDATE SET sync_token = excluded.sync_token, full_sync_at = excluded.full_sync_at, last_sync_at = excluded.last_sync_at, last_error = excluded.last_error`)
      .run(calendarId, n.sync_token, n.full_sync_at, n.last_sync_at, n.last_error);
  }
  remotes(): (ReturnType<CalendarState['remote']> & { calendar_id: string })[] { return this.db.prepare('SELECT * FROM calendar_remote').all() as any[]; }

  accounts(provider?: string): Account[] {
    return (provider ? this.db.prepare('SELECT * FROM calendar_accounts WHERE provider = ? ORDER BY account').all(provider) : this.db.prepare('SELECT * FROM calendar_accounts ORDER BY provider, account').all()) as any[];
  }
  upsertAccount(provider: string, account: string, patch: Partial<Omit<Account, 'provider' | 'account'>> = {}) {
    const cur = (this.db.prepare('SELECT * FROM calendar_accounts WHERE provider = ? AND account = ?').get(provider, account) as any) as Account | undefined;
    const n = { status: 'connected', info: '', connected_at: new Date().toISOString(), last_sync_at: null, last_error: null, ...cur, ...patch };
    this.db.prepare(`INSERT INTO calendar_accounts (provider, account, status, info, connected_at, last_sync_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, account) DO UPDATE SET status = excluded.status, info = excluded.info, connected_at = excluded.connected_at, last_sync_at = excluded.last_sync_at, last_error = excluded.last_error`)
      .run(provider, account, n.status, n.info, n.connected_at, n.last_sync_at, n.last_error);
  }
  deleteAccount(provider: string, account: string) { this.db.prepare('DELETE FROM calendar_accounts WHERE provider = ? AND account = ?').run(provider, account); }
}
