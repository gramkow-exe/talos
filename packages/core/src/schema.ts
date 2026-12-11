// Talos v2 schema. The same SQL runs on the Mac daemon (node:sqlite) and on phones (expo-sqlite),
// so every device holds the same tables.
//
// Synced tables share these columns:
//   id          TEXT PK (UUIDv7 for new rows; legacy ids are kept when migrating)
//   created_at  ISO timestamp
//   updated_at  HLC of the latest change (see hlc.ts)
//   clocks      JSON {field: HLC}: per-field last-writer-wins on merge
//   deleted_at  tombstone (rows are never hard-deleted while devices may still sync them)
//   seq         server change counter; the Mac assigns it, phones pull `seq > lastSeq`

export const SYNC_COLUMNS = `
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  clocks TEXT NOT NULL DEFAULT '{}',
  deleted_at TEXT,
  seq INTEGER NOT NULL DEFAULT 0`;

/** Tables replicated to phones, in dependency order. */
export const SYNCED_TABLES = [
  'folders', 'tags', 'entity_tags', 'links', 'favorites', 'saved_views',
  'notes', 'blocks',
  'lists', 'tasks', 'habit_logs', 'reminders',
  'calendars', 'events',
  'attachments',
  'skills', 'prompts', 'agents', 'flows',
  'chats', 'chat_messages',
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

/** Columns a client may never set through sync (managed by the server). */
export const SERVER_COLUMNS = ['seq', 'clocks'] as const;

const t = (name: string, cols: string, extra = '') => `
CREATE TABLE ${name} (
  id TEXT PRIMARY KEY,${cols},${SYNC_COLUMNS}${extra}
);
CREATE INDEX idx_${name}_seq ON ${name}(seq);`;

/** Append-only migrations for the v2 schema. Index + 1 = version in `_migrations`. */
export const MIGRATIONS_V2: string[] = [
  `
  -- ── organisation ─────────────────────────────────────────────
  ${t('folders', `
  parent_id TEXT,
  name TEXT NOT NULL,
  icon TEXT,
  color TEXT,
  ord TEXT NOT NULL`)}
  ${t('tags', `
  name TEXT NOT NULL,
  color TEXT`)}
  ${t('entity_tags', `
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  tag_id TEXT NOT NULL`)}
  CREATE INDEX idx_entity_tags_entity ON entity_tags(entity_type, entity_id);
  CREATE INDEX idx_entity_tags_tag ON entity_tags(tag_id);
  ${t('links', `
  from_type TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_type TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'related'`)}
  CREATE INDEX idx_links_from ON links(from_type, from_id);
  CREATE INDEX idx_links_to ON links(to_type, to_id);
  ${t('favorites', `
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  ord TEXT NOT NULL`)}
  ${t('saved_views', `
  name TEXT NOT NULL,
  icon TEXT,
  entity_type TEXT NOT NULL,
  filter TEXT NOT NULL DEFAULT '{}',
  layout TEXT NOT NULL DEFAULT 'list',
  ord TEXT NOT NULL`)}

  -- ── notes (block based) ──────────────────────────────────────
  ${t('notes', `
  kind TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL DEFAULT '',
  icon TEXT,
  cover TEXT,
  folder_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  drawing TEXT`)}
  CREATE INDEX idx_notes_folder ON notes(folder_id);
  ${t('blocks', `
  note_id TEXT NOT NULL,
  parent_id TEXT,
  ord TEXT NOT NULL,
  type TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '{}',
  ref_type TEXT,
  ref_id TEXT`)}
  CREATE INDEX idx_blocks_note ON blocks(note_id, parent_id, ord);
  CREATE INDEX idx_blocks_ref ON blocks(ref_type, ref_id);

  -- ── tasks, habits, reminders ─────────────────────────────────
  ${t('lists', `
  name TEXT NOT NULL,
  icon TEXT,
  color TEXT,
  ord TEXT NOT NULL,
  folder_id TEXT,
  system_key TEXT`)}
  ${t('tasks', `
  list_id TEXT NOT NULL,
  parent_id TEXT,
  note_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  priority INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,
  due_time TEXT,
  start_at TEXT,
  end_at TEXT,
  rrule TEXT,
  is_habit INTEGER NOT NULL DEFAULT 0,
  habit_target INTEGER,
  completed_at TEXT,
  ord TEXT NOT NULL`)}
  CREATE INDEX idx_tasks_list ON tasks(list_id, parent_id, ord);
  CREATE INDEX idx_tasks_due ON tasks(due_date);
  ${t('habit_logs', `
  task_id TEXT NOT NULL,
  date TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 1`)}
  CREATE INDEX idx_habit_logs_task ON habit_logs(task_id, date);
  ${t('reminders', `
  target_type TEXT,
  target_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  remind_at TEXT NOT NULL,
  rrule TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  fired_at TEXT,
  snoozed_until TEXT`)}
  CREATE INDEX idx_reminders_due ON reminders(status, remind_at);
  CREATE INDEX idx_reminders_target ON reminders(target_type, target_id);

  -- ── calendar ─────────────────────────────────────────────────
  ${t('calendars', `
  source TEXT NOT NULL DEFAULT 'local',
  account TEXT,
  external_id TEXT,
  name TEXT NOT NULL,
  color TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  sync_token TEXT`)}
  ${t('events', `
  calendar_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT,
  meeting_url TEXT,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  tz TEXT,
  rrule TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  attendees TEXT NOT NULL DEFAULT '[]',
  external_id TEXT,
  etag TEXT`)}
  CREATE INDEX idx_events_range ON events(start_at, end_at);
  CREATE INDEX idx_events_external ON events(calendar_id, external_id);

  -- ── media ────────────────────────────────────────────────────
  ${t('attachments', `
  owner_type TEXT,
  owner_id TEXT,
  kind TEXT NOT NULL DEFAULT 'file',
  filename TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  duration_ms INTEGER,
  transcript TEXT,
  transcript_status TEXT,
  upload_status TEXT NOT NULL DEFAULT 'done'`)}
  CREATE INDEX idx_attachments_owner ON attachments(owner_type, owner_id);

  -- ── automation (agents and flows are separate entities now) ──
  ${t('skills', `
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT ''`)}
  ${t('prompts', `
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  source_type TEXT,
  source_id TEXT`)}
  ${t('agents', `
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  prompt TEXT NOT NULL DEFAULT '',
  ai TEXT NOT NULL,
  triggers TEXT NOT NULL DEFAULT '[]',
  approval TEXT,
  outputs TEXT NOT NULL DEFAULT '[]',
  settings TEXT NOT NULL DEFAULT '{}',
  layout TEXT NOT NULL DEFAULT '{}'`)}
  ${t('flows', `
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  nodes TEXT NOT NULL DEFAULT '[]',
  edges TEXT NOT NULL DEFAULT '[]',
  settings TEXT NOT NULL DEFAULT '{}'`)}
  ${t('chats', `
  title TEXT NOT NULL,
  agent TEXT NOT NULL,
  integration_id TEXT,
  model TEXT,
  cwd TEXT,
  mode TEXT NOT NULL DEFAULT 'read',
  skill_id TEXT,
  session_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0`)}
  ${t('chat_messages', `
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  attachments TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'done',
  error TEXT,
  meta TEXT NOT NULL DEFAULT '{}'`)}
  CREATE INDEX idx_chat_messages_chat ON chat_messages(chat_id, created_at);

  -- ── search (rebuilt from the tables above; not synced) ───────
  CREATE VIRTUAL TABLE search_fts USING fts5(
    entity_type UNINDEXED, entity_id UNINDEXED, title, body,
    tokenize = 'unicode61 remove_diacritics 2'
  );

  -- ── sync bookkeeping ─────────────────────────────────────────
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT INTO meta (key, value) VALUES ('seq', '0');
  `,
  // 2: bullet-point summary of audio items, written by the Mac's "Áudios → transcrição + resumo" automation.
  `
  ALTER TABLE attachments ADD COLUMN summary TEXT;
  ALTER TABLE attachments ADD COLUMN summary_status TEXT;
  `,
];

/** Mac-only tables (execution state, secrets references, devices). Not replicated. */
export const SERVER_MIGRATIONS_V2: string[] = [
  `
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
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE trigger_state (
    source_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    last_checked_at TEXT,
    last_fired_at TEXT,
    state TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (source_id, node_id)
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    source_type TEXT NOT NULL DEFAULT 'flow',
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    status TEXT NOT NULL,
    trigger TEXT NOT NULL,
    output TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    seen_at TEXT,
    edited_result TEXT,
    edited_at TEXT
  );
  CREATE INDEX idx_runs_source ON runs(source_id, created_at);
  CREATE INDEX idx_runs_status ON runs(status);
  CREATE TABLE run_steps (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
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
  CREATE INDEX idx_run_steps_run ON run_steps(run_id);
  CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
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
  CREATE INDEX idx_approvals_status ON approvals(status);
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    platform TEXT,
    token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT,
    last_seq INTEGER NOT NULL DEFAULT 0,
    revoked_at TEXT
  );
  CREATE TABLE applied_mutations (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );
  `,
];
