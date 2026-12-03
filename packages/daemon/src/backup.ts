// Full, self-describing backups of everything Talos stores (DB + JSON dump + Markdown + files).
// Works straight on the SQLite file, so it runs with or without the daemon.
import { DatabaseSync } from 'node:sqlite';
import {
  mkdirSync, writeFileSync, existsSync, readdirSync, statSync, readFileSync, cpSync, rmSync, copyFileSync,
} from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_DIR, DB_PATH, DB_V2_PATH, SCHEMA_MARKER, activeDbPath } from './paths.ts';
import { Store } from './store.ts';
import { exportToDir } from './exporter.ts';
import { DataRepo } from './v2/repo.ts';
import { StoreV2 } from './v2/store.ts';
import { BrainV2 } from './v2/brain.ts';

export const BACKUPS_DIR = process.env.TALOS_BACKUPS_DIR || join(DATA_DIR, 'backups');
const FILE_DIRS = ['attachments', 'artifacts', 'chats', 'files'];
const isV2Db = (db: DatabaseSync) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='_schema'`).get();

export interface BackupManifest {
  talosBackup: 1;
  label: string;
  createdAt: string;
  source: { db: string; dataDir: string };
  schemaVersion: number | null;
  /** 1 = legacy schema, 2 = @talos/core schema */
  schema?: 1 | 2;
  tables: Record<string, number>;
  files: Record<string, { size: number; sha256: string }>;
}

const sha256 = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const safe = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Sem título';

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.isFile()) out.push(p);
  }
  return out;
}

function userTables(db: DatabaseSync): string[] {
  // Skip FTS shadow tables; the FTS index is rebuilt from `notes`.
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[])
    .map((r) => r.name)
    .filter((n) => !/^notes_fts(_|$)/.test(n));
}

/** Notes as plain Markdown files (one folder per note folder), readable without Talos. */
function writeMarkdown(db: DatabaseSync, dir: string) {
  const has = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='notes'`).get();
  if (!has) return 0;
  if (isV2Db(db)) return writeMarkdownV2(db, dir);
  const rows = db.prepare('SELECT * FROM notes ORDER BY created_at').all() as any[];
  const used = new Set<string>();
  for (const n of rows) {
    const folder = n.folder ? join(dir, ...String(n.folder).split('/').map(safe)) : dir;
    mkdirSync(folder, { recursive: true });
    const ext = n.kind === 'drawing' ? '.excalidraw' : '.md';
    let base = safe(n.title);
    for (let i = 2; used.has(join(folder, base + ext).toLowerCase()); i++) base = `${safe(n.title)} ${i}`;
    used.add(join(folder, base + ext).toLowerCase());
    if (n.kind === 'drawing') { writeFileSync(join(folder, base + ext), n.body || '{}'); continue; }
    let tags: string[] = [];
    try { tags = JSON.parse(n.tags || '[]'); } catch { /* ignore */ }
    const fm = ['---', `id: ${n.id}`, `created: ${n.created_at}`, `updated: ${n.updated_at}`];
    if (n.pinned) fm.push('pinned: true');
    if (n.archived) fm.push('archived: true');
    if (tags.length) fm.push('tags:', ...tags.map((t) => `  - ${t}`));
    fm.push('---', '');
    writeFileSync(join(folder, base + ext), fm.join('\n') + (n.body ?? ''));
  }
  return rows.length;
}

function writeMarkdownV2(db: DatabaseSync, dir: string) {
  const brain = new BrainV2(new DataRepo(db));
  const folders = new Map<string, { name: string; parent: string | null }>();
  for (const f of db.prepare('SELECT id, name, parent_id FROM folders WHERE deleted_at IS NULL').all() as any[]) folders.set(f.id, { name: f.name, parent: f.parent_id });
  const pathOf = (id: string | null): string[] => { const f = id ? folders.get(id) : null; return f ? [...pathOf(f.parent), safe(f.name)] : []; };
  const used = new Set<string>();
  const rows = db.prepare('SELECT * FROM notes WHERE deleted_at IS NULL ORDER BY created_at').all() as any[];
  for (const n of rows) {
    const folder = join(dir, ...pathOf(n.folder_id));
    mkdirSync(folder, { recursive: true });
    const ext = n.kind === 'drawing' ? '.excalidraw' : '.md';
    let base = safe(n.title);
    for (let i = 2; used.has(join(folder, base + ext).toLowerCase()); i++) base = `${safe(n.title)} ${i}`;
    used.add(join(folder, base + ext).toLowerCase());
    if (n.kind === 'drawing') { writeFileSync(join(folder, base + ext), n.drawing || '{}'); continue; }
    const fm = ['---', `id: ${n.id}`, `created: ${n.created_at}`, ...(n.pinned ? ['pinned: true'] : []), ...(n.archived ? ['archived: true'] : []), '---', ''];
    writeFileSync(join(folder, base + ext), fm.join('\n') + brain.noteMarkdown(n.id));
  }
  // Task lists as Markdown checklists too, so a backup is readable without Talos.
  const lists = db.prepare('SELECT id, name FROM lists WHERE deleted_at IS NULL ORDER BY ord').all() as any[];
  if (lists.length) {
    mkdirSync(join(dir, '_Listas'), { recursive: true });
    for (const l of lists) {
      const tasks = db.prepare('SELECT title, status, due_date, parent_id, id FROM tasks WHERE list_id = ? AND deleted_at IS NULL ORDER BY ord').all(l.id) as any[];
      const depth = (t: any): number => { const p = tasks.find((x) => x.id === t.parent_id); return p ? depth(p) + 1 : 0; };
      writeFileSync(join(dir, '_Listas', safe(l.name) + '.md'), `# ${l.name}\n\n` + tasks.map((t) => `${'  '.repeat(depth(t))}- [${t.status === 'done' ? 'x' : ' '}] ${t.title}${t.due_date ? ` 📅 ${t.due_date}` : ''}`).join('\n') + '\n');
    }
  }
  return rows.length;
}

export function createBackup(opts: { label?: string; dbPath?: string; dataDir?: string; outDir?: string } = {}) {
  const dbPath = opts.dbPath ?? activeDbPath();
  const dataDir = opts.dataDir ?? DATA_DIR;
  const label = (opts.label ?? 'manual').replace(/[^a-zA-Z0-9_-]+/g, '-');
  if (!existsSync(dbPath)) throw new Error(`banco não encontrado: ${dbPath}`);
  const dest = join(opts.outDir ?? BACKUPS_DIR, `${stamp()}-${label}`);
  mkdirSync(join(dest, 'json'), { recursive: true });

  // 1. Consistent copy of the DB, WAL included (VACUUM INTO reads through the WAL).
  const live = new DatabaseSync(dbPath);
  live.exec('PRAGMA busy_timeout = 10000');
  const dbCopy = join(dest, 'talos.db');
  live.prepare('VACUUM INTO ?').run(dbCopy);
  live.close();

  // 2. Everything else is read from the copy, so it matches the DB file exactly.
  const db = new DatabaseSync(dbCopy, { readOnly: true });
  const integrity = (db.prepare('PRAGMA integrity_check').get() as any)?.integrity_check;
  if (integrity !== 'ok') throw new Error(`integrity_check falhou na cópia: ${integrity}`);
  const tables: Record<string, number> = {};
  for (const t of userTables(db)) {
    const rows = db.prepare(`SELECT * FROM "${t}"`).all();
    tables[t] = rows.length;
    writeFileSync(join(dest, 'json', `${t}.json`), JSON.stringify(rows, null, 2) + '\n');
  }
  let schemaVersion: number | null = null;
  const schema: 1 | 2 = isV2Db(db) ? 2 : 1;
  try {
    schemaVersion = schema === 2
      ? (db.prepare(`SELECT version AS v FROM _schema WHERE name = 'core'`).get() as any)?.v ?? null
      : (db.prepare('SELECT MAX(version) AS v FROM _migrations').get() as any)?.v ?? null;
  } catch { /* none */ }
  const notes = writeMarkdown(db, join(dest, 'notes'));
  db.close();

  // 3. Workspace (flows/skills/integrations without secrets), from the copy.
  try {
    const wdb = new DatabaseSync(dbCopy, { readOnly: true });
    exportToDir(schema === 2 ? new StoreV2(wdb, new DataRepo(wdb)) : new Store(wdb), join(dest, 'workspace'));
    wdb.close();
  } catch (e: any) {
    writeFileSync(join(dest, 'workspace-error.txt'), String(e?.stack ?? e));
  }

  // 4. Files that live next to the DB.
  for (const d of FILE_DIRS) {
    const src = join(dataDir, d);
    if (existsSync(src)) cpSync(src, join(dest, 'files', d), { recursive: true });
  }

  // 5. Manifest with row counts and checksums of every file in the backup.
  const files: BackupManifest['files'] = {};
  for (const p of walk(dest)) files[relative(dest, p)] = { size: statSync(p).size, sha256: sha256(p) };
  const manifest: BackupManifest = {
    talosBackup: 1, label, createdAt: new Date().toISOString(),
    source: { db: dbPath, dataDir }, schemaVersion, schema, tables, files,
  };
  writeFileSync(join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(dest, 'README.txt'), [
    `Backup do Talos — ${manifest.createdAt} (${label})`,
    '',
    'talos.db     cópia consistente do SQLite (abra com sqlite3 ou restaure com `talos restore <esta pasta>`)',
    'json/        todas as tabelas em JSON (uma por arquivo), independente de schema',
    'notes/       notas em Markdown com frontmatter (desenhos em .excalidraw)',
    'workspace/   fluxos, skills e integrações (sem segredos; segredos ficam no Keychain)',
    'files/       anexos, artefatos e arquivos de chat',
    'manifest.json  contagem de linhas por tabela + sha256 de cada arquivo',
    '',
  ].join('\n'));
  return { dir: dest, tables, notes, files: Object.keys(files).length };
}

/** Recompute checksums and compare row counts of the copied DB against the manifest. */
export function verifyBackup(dir: string) {
  const m: BackupManifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const problems: string[] = [];
  for (const [rel, f] of Object.entries(m.files)) {
    const p = join(dir, rel);
    if (!existsSync(p)) { problems.push(`faltando: ${rel}`); continue; }
    if (sha256(p) !== f.sha256) problems.push(`checksum diferente: ${rel}`);
  }
  const db = new DatabaseSync(join(dir, 'talos.db'), { readOnly: true });
  for (const [t, n] of Object.entries(m.tables)) {
    const c = (db.prepare(`SELECT count(*) AS c FROM "${t}"`).get() as any).c;
    if (c !== n) problems.push(`${t}: manifest ${n}, banco ${c}`);
  }
  db.close();
  return { ok: problems.length === 0, problems, manifest: m };
}

/** Compare a backup's row counts with a live DB (used right after taking it). */
export function compareWithLive(dir: string, dbPath = activeDbPath()) {
  const m: BackupManifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const diff: Record<string, { backup: number; live: number }> = {};
  for (const [t, n] of Object.entries(m.tables)) {
    const c = (db.prepare(`SELECT count(*) AS c FROM "${t}"`).get() as any).c;
    if (c !== n) diff[t] = { backup: n, live: c };
  }
  db.close();
  return diff;
}

export function listBackups(root = BACKUPS_DIR) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, 'manifest.json')))
    .map((e) => {
      const m: BackupManifest = JSON.parse(readFileSync(join(root, e.name, 'manifest.json'), 'utf8'));
      return { name: e.name, dir: join(root, e.name), label: m.label, createdAt: m.createdAt };
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Keep the newest `daily` automatic backups plus one per ISO week for `weekly` weeks.
 * Only touches backups labelled `auto`; manual/named ones (e.g. pre-v2) are never removed.
 */
export function pruneBackups(opts: { daily?: number; weekly?: number; root?: string } = {}) {
  const daily = opts.daily ?? 14, weekly = opts.weekly ?? 8;
  const autos = listBackups(opts.root).filter((b) => b.label === 'auto').reverse(); // newest first
  const keep = new Set(autos.slice(0, daily).map((b) => b.name));
  const weeks = new Set<string>();
  for (const b of autos) {
    const d = new Date(b.createdAt);
    const wk = `${d.getFullYear()}-${Math.floor((d.getTime() - new Date(d.getFullYear(), 0, 1).getTime()) / 6048e5)}`;
    if (weeks.has(wk) || weeks.size >= weekly) continue;
    weeks.add(wk); keep.add(b.name);
  }
  const removed: string[] = [];
  for (const b of autos) if (!keep.has(b.name)) { rmSync(b.dir, { recursive: true, force: true }); removed.push(b.name); }
  return removed;
}

/** Daily automatic backup, called by the daemon; skips if one was taken in the last 20h. */
export function autoBackupIfDue() {
  const last = listBackups().filter((b) => b.label === 'auto').pop();
  if (last && Date.now() - new Date(last.createdAt).getTime() < 20 * 3600e3) return null;
  const r = createBackup({ label: 'auto' });
  pruneBackups();
  return r;
}

/**
 * Restore a backup into the data dir. The current DB is backed up first (label `pre-restore`).
 * The daemon must be stopped (the CLI does this).
 */
export function restoreBackup(dir: string, opts: { dbPath?: string; dataDir?: string } = {}) {
  const v = verifyBackup(dir);
  if (!v.ok) throw new Error(`backup inválido:\n  ${v.problems.join('\n  ')}`);
  const schema = v.manifest.schema ?? 1;
  const dbPath = opts.dbPath ?? (schema === 2 ? DB_V2_PATH : DB_PATH), dataDir = opts.dataDir ?? DATA_DIR;
  let safety: string | null = null;
  if (existsSync(dbPath)) safety = createBackup({ label: 'pre-restore', dbPath, dataDir }).dir;
  mkdirSync(dirname(dbPath), { recursive: true });
  for (const sfx of ['-wal', '-shm']) rmSync(dbPath + sfx, { force: true });
  copyFileSync(join(dir, 'talos.db'), dbPath);
  for (const d of FILE_DIRS) {
    const src = join(dir, 'files', d);
    if (existsSync(src)) cpSync(src, join(dataDir, d), { recursive: true });
  }
  // The daemon must run on the schema that was restored.
  if (!opts.dbPath) writeFileSync(SCHEMA_MARKER, String(schema));
  return { restored: dir, safety, schema };
}
