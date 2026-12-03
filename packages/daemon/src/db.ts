import { DatabaseSync } from 'node:sqlite';

// Versioned migrations. Append only — never edit an applied migration.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE flows (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'flow',
    enabled INTEGER NOT NULL DEFAULT 1,
    nodes TEXT NOT NULL DEFAULT '[]',
    edges TEXT NOT NULL DEFAULT '[]',
    settings TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE trigger_state (
    flow_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    last_checked_at TEXT,
    last_fired_at TEXT,
    state TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (flow_id, node_id)
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    flow_id TEXT NOT NULL,
    flow_name TEXT NOT NULL,
    status TEXT NOT NULL,
    trigger TEXT NOT NULL,
    output TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    attempt INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX runs_flow ON runs(flow_id, created_at DESC);
  CREATE INDEX runs_status ON runs(status);
  CREATE TABLE run_steps (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    node_name TEXT NOT NULL,
    node_type TEXT NOT NULL,
    step_key TEXT NOT NULL,
    status TEXT NOT NULL,
    input TEXT,
    output TEXT,
    ports TEXT,
    log TEXT NOT NULL DEFAULT '',
    error TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX steps_run ON run_steps(run_id, started_at);
  CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    flow_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    step_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    fields TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL,
    response TEXT,
    created_at TEXT NOT NULL,
    responded_at TEXT,
    expires_at TEXT
  );
  CREATE INDEX approvals_status ON approvals(status);
  CREATE TABLE integrations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    secrets TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'unknown',
    info TEXT NOT NULL DEFAULT '',
    checked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE skills (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    agent TEXT NOT NULL,
    integration_id TEXT,
    model TEXT,
    cwd TEXT,
    mode TEXT NOT NULL DEFAULT 'read',
    skill_id TEXT,
    session_id TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX chats_updated ON chats(updated_at DESC);
  CREATE TABLE chat_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'done',
    error TEXT,
    meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_messages_chat ON chat_messages(chat_id, created_at);
  `,
  `
  ALTER TABLE runs ADD COLUMN seen_at TEXT;
  UPDATE runs SET seen_at = COALESCE(finished_at, created_at);
  CREATE INDEX runs_unseen ON runs(seen_at, status);
  `,
  `
  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    folder TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX notes_updated ON notes(archived, updated_at DESC);
  CREATE VIRTUAL TABLE notes_fts USING fts5(note_id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2');
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    parent_id TEXT,
    depth INTEGER NOT NULL DEFAULT 0,
    ord INTEGER NOT NULL DEFAULT 0,
    line INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    due TEXT,
    remind_at TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    repeat TEXT,
    done_at TEXT
  );
  CREATE INDEX tasks_note ON tasks(note_id, ord);
  CREATE INDEX tasks_open ON tasks(done, due);
  CREATE TABLE reminders (
    id TEXT PRIMARY KEY,
    task_id TEXT,
    note_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    remind_at TEXT NOT NULL,
    repeat TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    fired_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX reminders_due ON reminders(status, remind_at);
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    size INTEGER NOT NULL DEFAULT 0,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachments_note ON attachments(note_id);
  `,
  `
  ALTER TABLE runs ADD COLUMN edited_result TEXT;
  ALTER TABLE runs ADD COLUMN edited_at TEXT;
  `,
  `
  ALTER TABLE tasks ADD COLUMN done_time TEXT;
  `,
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM _migrations').get() as { v: number | null };
  const current = row?.v ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.prepare('INSERT INTO _migrations (version, applied_at) VALUES (?, ?)').run(i + 1, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}
