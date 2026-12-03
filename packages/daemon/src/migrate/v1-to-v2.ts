// One-shot migration from the v1 database (notes-as-markdown, tasks parsed from text, agents and
// flows in one table) to the v2 schema in @talos/core. Reads a v1 DB (normally the `pre-v2`
// backup) read-only and writes a brand new v2 DB file; the v1 file is never modified.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, rmSync } from 'node:fs';
import {
  MIGRATIONS_V2, SERVER_MIGRATIONS_V2, SYNCED_TABLES, hlcFromIso, keysBetween, markdownToBlocks, blocksToText,
  legacyRepeatToRrule, agentShape, type Block, type FlowNode,
} from '@talos/core';
import { parseTasks } from '../brain/markdown.ts';

const INBOX_LIST_ID = 'list_inbox';
const TASK_GROUPS_FOLDER = 'Tarefas';
/** ntfy topic v1 used when none was configured (brain/reminders.ts DEFAULT_NTFY). */
const LEGACY_NTFY_TOPIC = 'gramkow-exe';

export interface MigrationReport {
  source: string;
  dest: string;
  counts: Record<string, { v1: number | null; v2: number }>;
  mapping: {
    lists: { id: string; name: string; fromNote: string | null; tasks: number }[];
    notes: { id: string; title: string; blocks: number; folder: string | null }[];
    agents: { id: string; name: string }[];
    flows: { id: string; name: string; wasBot: boolean }[];
    prompts: number;
  };
  warnings: string[];
}

type Row = Record<string, any>;
const json = (v: string | null | undefined, d: any) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };

export function migrateV1toV2(srcPath: string, destPath: string, opts: { force?: boolean } = {}): MigrationReport {
  if (!existsSync(srcPath)) throw new Error(`banco v1 não encontrado: ${srcPath}`);
  if (existsSync(destPath)) {
    if (!opts.force) throw new Error(`${destPath} já existe (use --force para recriar)`);
    for (const s of ['', '-wal', '-shm']) rmSync(destPath + s, { force: true });
  }
  const src = new DatabaseSync(srcPath, { readOnly: true });
  const dst = new DatabaseSync(destPath);
  dst.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  dst.exec('CREATE TABLE _schema (name TEXT PRIMARY KEY, version INTEGER NOT NULL, applied_at TEXT NOT NULL)');
  const nowIso = new Date().toISOString();
  for (const [name, list] of [['core', MIGRATIONS_V2], ['server', SERVER_MIGRATIONS_V2]] as const) {
    list.forEach((sql) => dst.exec(sql));
    dst.prepare('INSERT INTO _schema (name, version, applied_at) VALUES (?, ?, ?)').run(name, list.length, nowIso);
  }

  const warnings: string[] = [];
  const all = (sql: string, ...p: any[]) => src.prepare(sql).all(...p) as Row[];
  const has = (table: string) => !!src.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table);
  let seq = 0;

  /** Insert a synced row: fills created/updated (HLC from the legacy timestamp) and assigns `seq`. */
  const put = (table: string, row: Row, created?: string | null, updated?: string | null) => {
    const r: Row = { ...row, created_at: created ?? nowIso, updated_at: hlcFromIso(updated ?? created ?? nowIso), seq: ++seq };
    const cols = Object.keys(r);
    dst.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      .run(...cols.map((c) => (typeof r[c] === 'boolean' ? (r[c] ? 1 : 0) : r[c] ?? null)));
  };
  /** Insert a Mac-only row as-is. */
  const raw = (table: string, row: Row) => {
    const cols = Object.keys(row);
    dst.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c] ?? null));
  };

  dst.exec('BEGIN');
  try {
    // ── notes: classify ───────────────────────────────────────────────────────
    const v1Notes = has('notes') ? all('SELECT * FROM notes ORDER BY created_at') : [];
    const v1Tasks = has('tasks') ? all('SELECT * FROM tasks ORDER BY note_id, ord') : [];
    const tasksByNote = new Map<string, Row[]>();
    for (const t of v1Tasks) { const a = tasksByNote.get(t.note_id) ?? []; a.push(t); tasksByNote.set(t.note_id, a); }
    const inboxNote = v1Notes.find((n) => n.title === 'Inbox' && n.pinned) ?? v1Notes.find((n) => n.title === 'Inbox');

    // Cross-check: tasks parsed from the note bodies must match the tasks table.
    for (const n of v1Notes) {
      if (n.kind === 'drawing') continue;
      const parsed = parseTasks(n.body ?? '', { assignIds: false }).tasks.map((t) => t.id).sort();
      const stored = (tasksByNote.get(n.id) ?? []).map((t) => t.id).sort();
      if (parsed.join() !== stored.join()) warnings.push(`nota "${n.title}": tarefas no texto (${parsed.length}) ≠ tabela (${stored.length})`);
    }

    // ── folders (string paths → tree) ─────────────────────────────────────────
    const folderIds = new Map<string, string>(); // path → id
    const folderPaths = [...new Set(v1Notes.map((n) => String(n.folder ?? '')).filter(Boolean)
      .flatMap((p) => p.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))))].sort();
    const ensureFolder = (path: string): string => {
      if (folderIds.has(path)) return folderIds.get(path)!;
      const parts = path.split('/');
      if (parts.length > 1) ensureFolder(parts.slice(0, -1).join('/'));
      const id = 'fld_' + path.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
      folderIds.set(path, id);
      return id;
    };
    // Only create folders that will actually contain notes (decided below), so collect first.
    const usedFolders = new Set<string>();

    // ── lists ─────────────────────────────────────────────────────────────────
    const lists: MigrationReport['mapping']['lists'] = [];
    const listOfNote = new Map<string, string>();
    put('lists', { id: INBOX_LIST_ID, name: 'Inbox', icon: 'inbox', ord: 'V', system_key: 'inbox' }, inboxNote?.created_at, inboxNote?.updated_at);
    lists.push({ id: INBOX_LIST_ID, name: 'Inbox', fromNote: inboxNote?.id ?? null, tasks: 0 });
    if (inboxNote) listOfNote.set(inboxNote.id, INBOX_LIST_ID);
    const groupNotes = v1Notes.filter((n) => n.folder === TASK_GROUPS_FOLDER && n.kind !== 'drawing');
    const groupKeys = keysBetween('V', null, groupNotes.length);
    groupNotes.forEach((n, i) => {
      const id = 'list_' + String(n.id).replace(/^note_/, '');
      put('lists', { id, name: n.title, ord: groupKeys[i], system_key: null }, n.created_at, n.updated_at);
      listOfNote.set(n.id, id);
      lists.push({ id, name: n.title, fromNote: n.id, tasks: 0 });
    });

    // ── tasks ─────────────────────────────────────────────────────────────────
    const taskIds = new Set<string>();
    // Order: per (list, parent); tasks from the Inbox note first, then other notes in note order.
    const groups = new Map<string, Row[]>();
    for (const n of v1Notes) {
      for (const t of tasksByNote.get(n.id) ?? []) {
        const list = listOfNote.get(n.id) ?? INBOX_LIST_ID;
        const key = `${list}|${t.parent_id || ''}`;
        const a = groups.get(key) ?? []; a.push({ ...t, _list: list, _fromNote: listOfNote.has(n.id) ? null : n.id, _created: n.created_at, _updated: n.updated_at });
        groups.set(key, a);
      }
    }
    for (const [key, arr] of groups) {
      if (key.startsWith(INBOX_LIST_ID + '|') && inboxNote) arr.sort((a, b) => Number(a.note_id !== inboxNote.id) - Number(b.note_id !== inboxNote.id));
      const keys = keysBetween(null, null, arr.length);
      arr.forEach((t, i) => {
        const completed = t.done ? (t.done_time ?? (t.done_at ? `${t.done_at}T12:00:00.000Z` : t._updated)) : null;
        put('tasks', {
          id: t.id, list_id: t._list, parent_id: t.parent_id || null, note_id: t._fromNote, title: t.text,
          status: t.done ? 'done' : 'todo', priority: t.priority ?? 0, due_date: t.due || null,
          rrule: legacyRepeatToRrule(t.repeat), completed_at: completed, ord: keys[i],
        }, t._created, completed ?? t._updated);
        taskIds.add(t.id);
        const l = lists.find((x) => x.id === t._list); if (l) l.tasks++;
      });
    }

    // ── reminders ─────────────────────────────────────────────────────────────
    const v1Reminders = has('reminders') ? all('SELECT * FROM reminders') : [];
    const remindedTasks = new Set<string>();
    for (const r of v1Reminders) {
      const target = r.task_id && taskIds.has(r.task_id) ? r.task_id : null;
      if (r.task_id && !target) warnings.push(`lembrete "${r.title}" apontava para tarefa inexistente ${r.task_id}; mantido sem vínculo`);
      if (target) remindedTasks.add(target);
      put('reminders', {
        id: r.id, target_type: target ? 'task' : null, target_id: target, title: r.title, body: r.body ?? '',
        remind_at: r.remind_at, rrule: legacyRepeatToRrule(r.repeat), status: r.status, fired_at: r.fired_at,
      }, r.created_at, r.updated_at);
    }
    for (const t of v1Tasks) {
      if (t.remind_at && !remindedTasks.has(t.id)) {
        put('reminders', { id: `rem_${t.id}`, target_type: 'task', target_id: t.id, title: t.text, remind_at: t.remind_at, rrule: legacyRepeatToRrule(t.repeat), status: t.done ? 'done' : 'pending' });
        warnings.push(`tarefa "${t.text}" tinha lembrete sem linha em reminders; criado`);
      }
    }

    // ── notes → blocks ────────────────────────────────────────────────────────
    const notesOut: MigrationReport['mapping']['notes'] = [];
    const noteIdByTitle = new Map<string, string>();
    const pendingNotes: { n: Row; blocks: Block[]; folderPath: string | null }[] = [];
    for (const n of v1Notes) {
      if (n.kind === 'drawing') { pendingNotes.push({ n, blocks: [], folderPath: n.folder || null }); continue; }
      let counter = 0;
      const { blocks, tasks: refs } = markdownToBlocks(n.body ?? '', { title: n.title, newId: () => `blk_${String(n.id).replace(/^note_/, '')}_${++counter}` });
      for (const ref of refs) {
        const b = blocks.find((x) => x.id === ref.blockId)!;
        if (ref.taskId && taskIds.has(ref.taskId)) b.refId = ref.taskId;
        else { b.type = 'paragraph'; b.refType = null; b.content = { text: `- [${ref.done ? 'x' : ' '}] ${ref.text}` }; }
      }
      const isList = listOfNote.has(n.id);
      const extra = blocks.filter((b) => b.type !== 'task');
      if (isList && extra.length === 0) continue; // the note was only a checklist: it lives on as a list
      if (isList) warnings.push(`nota "${n.title}" virou lista e também nota (tinha conteúdo além das tarefas)`);
      pendingNotes.push({ n, blocks, folderPath: n.folder || null });
    }
    for (const p of pendingNotes) if (p.folderPath) { usedFolders.add(p.folderPath); }
    // Create folders (with parents) in path order.
    for (const path of folderPaths) {
      if (![...usedFolders].some((u) => u === path || u.startsWith(path + '/'))) continue;
      const id = ensureFolder(path);
      const parts = path.split('/');
      const parent = parts.length > 1 ? folderIds.get(parts.slice(0, -1).join('/')) ?? null : null;
      put('folders', { id, parent_id: parent, name: parts[parts.length - 1], icon: path === 'Diário' ? 'calendar' : 'folder', ord: 'V' });
    }
    // Sibling ordering for folders by name.
    {
      const fl = dst.prepare('SELECT id, parent_id, name FROM folders ORDER BY name').all() as Row[];
      const byParent = new Map<string, Row[]>();
      for (const f of fl) { const k = f.parent_id ?? ''; const a = byParent.get(k) ?? []; a.push(f); byParent.set(k, a); }
      for (const arr of byParent.values()) keysBetween(null, null, arr.length).forEach((k, i) => dst.prepare('UPDATE folders SET ord=? WHERE id=?').run(k, arr[i].id));
    }
    for (const { n, blocks, folderPath } of pendingNotes) {
      put('notes', {
        id: n.id, kind: n.kind === 'drawing' ? 'drawing' : 'note', title: n.title, folder_id: folderPath ? folderIds.get(folderPath) ?? null : null,
        pinned: n.pinned ? 1 : 0, archived: n.archived ? 1 : 0, drawing: n.kind === 'drawing' ? n.body : null,
      }, n.created_at, n.updated_at);
      for (const b of blocks) {
        put('blocks', {
          id: b.id, note_id: n.id, parent_id: b.parentId, ord: b.ord, type: b.type, content: JSON.stringify(b.content),
          ref_type: b.refType ?? null, ref_id: b.refId ?? null,
        }, n.created_at, n.updated_at);
      }
      noteIdByTitle.set(String(n.title).toLowerCase(), n.id);
      notesOut.push({ id: n.id, title: n.title, blocks: blocks.length, folder: folderPath });
      // A list note that kept extra content is linked to its list.
      const listId = listOfNote.get(n.id);
      if (listId) put('links', { id: `lnk_${listId}_${n.id}`, from_type: 'list', from_id: listId, to_type: 'note', to_id: n.id, kind: 'related' });
    }
    // Tasks that came from a regular note are linked back to it (they also appear there as task blocks).
    // ── tags & wikilinks ──────────────────────────────────────────────────────
    const tagIds = new Map<string, string>();
    for (const n of v1Notes) {
      for (const tag of json(n.tags, []) as string[]) {
        const key = tag.toLowerCase();
        if (!tagIds.has(key)) { const id = 'tag_' + key.replace(/[^a-z0-9]+/g, '_'); tagIds.set(key, id); put('tags', { id, name: tag }); }
        const target = noteIdByTitle.has(String(n.title).toLowerCase()) && notesOut.some((x) => x.id === n.id) ? { type: 'note', id: n.id } : null;
        const listId = listOfNote.get(n.id);
        const ent = target ?? (listId ? { type: 'list', id: listId } : null);
        if (ent) put('entity_tags', { id: `et_${ent.id}_${tagIds.get(key)}`, entity_type: ent.type, entity_id: ent.id, tag_id: tagIds.get(key) });
      }
      for (const m of String(n.body ?? '').matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)) {
        const to = noteIdByTitle.get(m[1].trim().toLowerCase());
        if (to && to !== n.id && notesOut.some((x) => x.id === n.id)) {
          const id = `lnk_${n.id}_${to}`;
          if (!dst.prepare('SELECT 1 FROM links WHERE id=?').get(id)) put('links', { id, from_type: 'note', from_id: n.id, to_type: 'note', to_id: to, kind: 'mention' });
        }
      }
    }

    // ── attachments ───────────────────────────────────────────────────────────
    for (const a of has('attachments') ? all('SELECT * FROM attachments') : []) {
      const kind = String(a.mime).startsWith('audio/') ? 'audio' : String(a.mime).startsWith('image/') ? 'image' : 'file';
      put('attachments', { id: a.id, owner_type: 'note', owner_id: a.note_id, kind, filename: a.filename, mime: a.mime, size: a.size }, a.created_at);
      raw('settings', { key: `attachment.path.${a.id}`, value: JSON.stringify(a.path) });
    }

    // ── skills, agents, flows, prompts ────────────────────────────────────────
    for (const s of has('skills') ? all('SELECT * FROM skills') : []) {
      put('skills', { id: s.id, name: s.name, description: s.description, instructions: s.instructions }, s.created_at, s.updated_at);
    }
    const agentsOut: MigrationReport['mapping']['agents'] = [];
    const flowsOut: MigrationReport['mapping']['flows'] = [];
    const sourceType = new Map<string, 'agent' | 'flow'>();
    let prompts = 0;
    for (const f of has('flows') ? all('SELECT * FROM flows ORDER BY created_at') : []) {
      const nodes: FlowNode[] = json(f.nodes, []);
      const shape = f.kind === 'bot' ? agentShape(nodes) : null;
      if (shape) {
        const { prompt = '', ...aiConfig } = shape.ai.config ?? {};
        put('agents', {
          id: f.id, name: f.name, description: f.description ?? '', enabled: f.enabled ? 1 : 0, prompt: String(prompt),
          ai: JSON.stringify({ ...shape.ai, config: aiConfig }), triggers: JSON.stringify(shape.triggers),
          approval: shape.approval ? JSON.stringify(shape.approval) : null, outputs: JSON.stringify(shape.outputs),
          settings: f.settings ?? '{}',
        }, f.created_at, f.updated_at);
        sourceType.set(f.id, 'agent');
        agentsOut.push({ id: f.id, name: f.name });
      } else {
        put('flows', {
          id: f.id, name: f.name, description: f.description ?? '', enabled: f.enabled ? 1 : 0,
          nodes: f.nodes, edges: f.edges, settings: f.settings ?? '{}',
        }, f.created_at, f.updated_at);
        sourceType.set(f.id, 'flow');
        flowsOut.push({ id: f.id, name: f.name, wasBot: f.kind === 'bot' });
        if (f.kind === 'bot') warnings.push(`"${f.name}" era bot mas não tem formato de agente (${nodes.map((n) => n.type).join(', ')}); migrado como fluxo`);
      }
      for (const n of nodes) {
        const p = n.type.startsWith('ai.') ? String(n.config?.prompt ?? '').trim() : '';
        if (!p) continue;
        put('prompts', {
          id: `prm_${f.id}_${n.id}`, name: `${f.name} — ${n.name}`, description: '', body: p,
          source_type: sourceType.get(f.id), source_id: f.id,
        }, f.created_at, f.updated_at);
        prompts++;
      }
    }

    // ── chats ─────────────────────────────────────────────────────────────────
    for (const c of has('chats') ? all('SELECT * FROM chats') : []) {
      const { created_at, updated_at, ...rest } = c;
      put('chats', rest, created_at, updated_at);
    }
    for (const m of has('chat_messages') ? all('SELECT * FROM chat_messages') : []) {
      const { created_at, ...rest } = m;
      put('chat_messages', rest, created_at, created_at);
    }

    // ── Mac-only tables ───────────────────────────────────────────────────────
    for (const i of has('integrations') ? all('SELECT * FROM integrations') : []) raw('integrations', i);
    for (const s of has('settings') ? all('SELECT * FROM settings') : []) raw('settings', s);
    // v1 pushed reminders to a built-in ntfy topic when none was configured; keep it so phones subscribed to it still ring.
    if (!dst.prepare(`SELECT 1 FROM settings WHERE key = 'ntfy'`).get()) raw('settings', { key: 'ntfy', value: JSON.stringify({ enabled: true, server: 'https://ntfy.sh', topic: LEGACY_NTFY_TOPIC, priority: 4 }) });
    for (const t of has('trigger_state') ? all('SELECT * FROM trigger_state') : []) {
      const { flow_id, ...rest } = t; raw('trigger_state', { source_id: flow_id, ...rest });
    }
    for (const r of has('runs') ? all('SELECT * FROM runs') : []) {
      const { flow_id, flow_name, ...rest } = r;
      raw('runs', { source_type: sourceType.get(flow_id) ?? 'flow', source_id: flow_id, source_name: flow_name, ...rest });
    }
    for (const s of has('run_steps') ? all('SELECT * FROM run_steps') : []) raw('run_steps', s);
    for (const a of has('approvals') ? all('SELECT * FROM approvals') : []) {
      const { flow_id, ...rest } = a; raw('approvals', { source_id: flow_id, ...rest });
    }

    // ── search index ──────────────────────────────────────────────────────────
    const ins = dst.prepare('INSERT INTO search_fts (entity_type, entity_id, title, body) VALUES (?, ?, ?, ?)');
    for (const n of dst.prepare('SELECT id, title FROM notes').all() as Row[]) {
      const bl = (dst.prepare('SELECT type, content FROM blocks WHERE note_id = ? ORDER BY ord').all(n.id) as Row[]).map((b) => ({ type: b.type, content: json(b.content, {}) }));
      ins.run('note', n.id, n.title, blocksToText(bl));
    }
    for (const t of dst.prepare('SELECT id, title, description FROM tasks').all() as Row[]) ins.run('task', t.id, t.title, t.description ?? '');

    // ── meta ──────────────────────────────────────────────────────────────────
    const meta = dst.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
    meta.run('seq', String(seq));
    meta.run('migrated_from', srcPath);
    meta.run('migrated_at', nowIso);
    dst.exec('COMMIT');
  } catch (e) {
    dst.exec('ROLLBACK');
    src.close(); dst.close();
    throw e;
  }

  // ── report & validation ─────────────────────────────────────────────────────
  const c1 = (t: string) => (has(t) ? (src.prepare(`SELECT count(*) AS c FROM ${t}`).get() as Row).c as number : null);
  const c2 = (t: string) => (dst.prepare(`SELECT count(*) AS c FROM ${t}`).get() as Row).c as number;
  const counts: MigrationReport['counts'] = {};
  for (const t of [...SYNCED_TABLES, 'integrations', 'settings', 'trigger_state', 'runs', 'run_steps', 'approvals']) counts[t] = { v1: null, v2: c2(t) };
  for (const t of ['tasks', 'skills', 'chats', 'chat_messages', 'integrations', 'trigger_state', 'runs', 'run_steps', 'approvals', 'attachments']) if (counts[t]) counts[t].v1 = c1(t);
  counts.reminders.v1 = c1('reminders');
  counts.flows.v1 = c1('flows');
  counts.notes.v1 = c1('notes');

  const fail: string[] = [];
  for (const t of ['tasks', 'skills', 'chats', 'chat_messages', 'integrations', 'trigger_state', 'runs', 'run_steps', 'approvals', 'attachments']) {
    if (counts[t].v1 !== null && counts[t].v1 !== counts[t].v2) fail.push(`${t}: v1 ${counts[t].v1} ≠ v2 ${counts[t].v2}`);
  }
  if ((counts.reminders.v1 ?? 0) > counts.reminders.v2) fail.push(`reminders: v1 ${counts.reminders.v1} > v2 ${counts.reminders.v2}`);
  if ((counts.flows.v1 ?? 0) !== counts.agents.v2 + counts.flows.v2) fail.push(`flows: v1 ${counts.flows.v1} ≠ agentes ${counts.agents.v2} + fluxos ${counts.flows.v2}`);
  const dangling = dst.prepare(`SELECT count(*) AS c FROM blocks WHERE ref_type='task' AND ref_id NOT IN (SELECT id FROM tasks)`).get() as Row;
  if (dangling.c) fail.push(`${dangling.c} blocos de tarefa sem tarefa`);
  const orphanTasks = dst.prepare(`SELECT count(*) AS c FROM tasks WHERE list_id NOT IN (SELECT id FROM lists) OR (parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM tasks))`).get() as Row;
  if (orphanTasks.c) fail.push(`${orphanTasks.c} tarefas órfãs`);
  const integrity = (dst.prepare('PRAGMA integrity_check').get() as Row).integrity_check;
  if (integrity !== 'ok') fail.push(`integrity_check: ${integrity}`);

  const report: MigrationReport = {
    source: srcPath, dest: destPath, counts,
    mapping: {
      lists: (dst.prepare('SELECT l.id, l.name, (SELECT count(*) FROM tasks t WHERE t.list_id = l.id) AS tasks FROM lists l ORDER BY ord').all() as Row[])
        .map((l) => ({ id: l.id, name: l.name, fromNote: null, tasks: l.tasks })),
      notes: (dst.prepare(`SELECT n.id, n.title, f.name AS folder, (SELECT count(*) FROM blocks b WHERE b.note_id = n.id) AS blocks FROM notes n LEFT JOIN folders f ON f.id = n.folder_id`).all() as Row[])
        .map((n) => ({ id: n.id, title: n.title, blocks: n.blocks, folder: n.folder })),
      agents: dst.prepare('SELECT id, name FROM agents').all() as any,
      flows: (dst.prepare('SELECT id, name FROM flows').all() as Row[]).map((f) => ({ id: f.id, name: f.name, wasBot: false })),
      prompts: c2('prompts'),
    },
    warnings,
  };
  src.close(); dst.close();
  if (fail.length) {
    const err = new Error(`migração inválida:\n  ${fail.join('\n  ')}`) as Error & { report?: MigrationReport };
    err.report = report;
    throw err;
  }
  return report;
}
