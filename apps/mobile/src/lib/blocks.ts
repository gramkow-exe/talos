// Block operations for the note editor (all through applyLocal, so they sync like any other change).
import { keyBetween, remove, upsert, uuidv7, type Mutation } from '@talos/core';
import { all, one, type Row } from './db';
import { applyLocal } from './mutate';
import { inboxId } from './actions';

export interface B extends Row { id: string; note_id: string; parent_id: string | null; ord: string; type: string; content: string; ref_type: string | null; ref_id: string | null }
export const LIST_TYPES = new Set(['bullet', 'numbered', 'task']);
export const TEXT_TYPES = new Set(['paragraph', 'heading', 'bullet', 'numbered', 'quote', 'code', 'task', 'callout', 'toggle']);

export const parseContent = (b: { content: string }): Record<string, any> => { try { return JSON.parse(b.content || '{}'); } catch { return {}; } };

const siblings = (noteId: string, parentId: string | null) => parentId
  ? all<B>('SELECT * FROM blocks WHERE note_id = ? AND parent_id = ? AND deleted_at IS NULL ORDER BY ord', noteId, parentId)
  : all<B>('SELECT * FROM blocks WHERE note_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY ord', noteId);
const get = (id: string) => one<B>('SELECT * FROM blocks WHERE id = ?', id);

export function setText(b: B, text: string) {
  if (b.type === 'task' && b.ref_id) { applyLocal([upsert('tasks', b.ref_id, { title: text })]); return; }
  applyLocal([upsert('blocks', b.id, { content: { ...parseContent(b), text } })]);
}

function nextSiblingOrd(b: B): string | null {
  const sib = siblings(b.note_id, b.parent_id);
  const i = sib.findIndex((x) => x.id === b.id);
  return sib[i + 1]?.ord ?? null;
}

function taskFor(noteId: string, title: string, ms: Mutation[]): string {
  const id = uuidv7();
  const list = inboxId();
  const last = one<Row>('SELECT max(ord) AS ord FROM tasks WHERE list_id = ? AND parent_id IS NULL', list)?.ord ?? null;
  ms.push(upsert('tasks', id, { list_id: list, note_id: noteId, title, description: '', status: 'todo', priority: 0, is_habit: 0, ord: keyBetween(last, null) }));
  return id;
}

/** Inserts a block after `after` (or at the end when null). Returns the new id. */
export function insertAfter(noteId: string, after: B | null, type: string, text = ''): string {
  const ms: Mutation[] = [];
  const id = uuidv7();
  let parent: string | null = null, ord: string;
  if (after) {
    const kids = siblings(noteId, after.id);
    if (kids.length && LIST_TYPES.has(after.type)) { parent = after.id; ord = keyBetween(null, kids[0].ord); }
    else { parent = after.parent_id; ord = keyBetween(after.ord, nextSiblingOrd(after)); }
  } else {
    const top = siblings(noteId, null);
    ord = keyBetween(top[top.length - 1]?.ord ?? null, null);
  }
  if (type === 'task') {
    const tid = taskFor(noteId, text, ms);
    ms.push(upsert('blocks', id, { note_id: noteId, parent_id: parent, ord, type: 'task', content: {}, ref_type: 'task', ref_id: tid }));
  } else ms.push(upsert('blocks', id, { note_id: noteId, parent_id: parent, ord, type, content: type === 'divider' ? {} : { text } }));
  applyLocal(ms);
  return id;
}

/** Enter: keep `before` in the block, move `after` into a new block of a continuing type. */
export function split(b: B, before: string, after: string): string {
  const nextType = LIST_TYPES.has(b.type) ? b.type : 'paragraph';
  setText(b, before);
  return insertAfter(b.note_id, get(b.id) ?? b, nextType, after);
}

export function convert(b: B, type: string, text: string) {
  if (b.type === type) return;
  const ms: Mutation[] = [];
  const base = { ...parseContent(b) };
  delete base.text;
  if (type === 'task') {
    const tid = taskFor(b.note_id, text, ms);
    ms.push(upsert('blocks', b.id, { type: 'task', content: {}, ref_type: 'task', ref_id: tid }));
  } else {
    if (b.type === 'task' && b.ref_id) ms.push(remove('tasks', b.ref_id));
    const content: Record<string, unknown> = type === 'divider' ? {} : { ...base, text };
    if (type === 'heading') content.level = content.level ?? 2; else delete content.level;
    ms.push(upsert('blocks', b.id, { type, content, ref_type: null, ref_id: null }));
  }
  applyLocal(ms);
}

export function removeBlock(b: B) {
  const ms: Mutation[] = [remove('blocks', b.id)];
  if (b.type === 'task' && b.ref_id) ms.push(remove('tasks', b.ref_id));
  // Children move up to this block's level, right where it was.
  const kids = siblings(b.note_id, b.id);
  if (kids.length) {
    let prev = b.ord;
    const next = nextSiblingOrd(b);
    for (const k of kids) { const o = keyBetween(prev, next); ms.push(upsert('blocks', k.id, { parent_id: b.parent_id, ord: o })); prev = o; }
  }
  applyLocal(ms);
}

/** Backspace at the start of `b`: append its text to `prev` and remove it. */
export function mergeInto(prev: B, b: B, bText: string, prevText: string) {
  setText(prev, prevText + bText);
  removeBlock(get(b.id) ?? b);
}

export function indent(b: B) {
  const sib = siblings(b.note_id, b.parent_id);
  const i = sib.findIndex((x) => x.id === b.id);
  if (i <= 0) return;
  const newParent = sib[i - 1];
  const kids = siblings(b.note_id, newParent.id);
  applyLocal([upsert('blocks', b.id, { parent_id: newParent.id, ord: keyBetween(kids[kids.length - 1]?.ord ?? null, null) })]);
}

export function outdent(b: B) {
  if (!b.parent_id) return;
  const parent = get(b.parent_id);
  if (!parent) return;
  applyLocal([upsert('blocks', b.id, { parent_id: parent.parent_id, ord: keyBetween(parent.ord, nextSiblingOrd(parent)) })]);
}

/** Flattened visible order with depth and list numbering. */
export function flatten(blocks: B[]): { b: B; depth: number; num: number }[] {
  const kids = new Map<string | null, B[]>();
  const ids = new Set(blocks.map((b) => b.id));
  for (const b of blocks) { const p = b.parent_id && ids.has(b.parent_id) ? b.parent_id : null; kids.set(p, [...(kids.get(p) ?? []), b]); }
  for (const a of kids.values()) a.sort((x, y) => (x.ord < y.ord ? -1 : x.ord > y.ord ? 1 : 0));
  const out: { b: B; depth: number; num: number }[] = [];
  const walk = (p: string | null, depth: number) => {
    let n = 0;
    for (const b of kids.get(p) ?? []) {
      n = b.type === 'numbered' ? n + 1 : 0;
      out.push({ b, depth, num: n });
      walk(b.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function setHeadingLevel(b: B, level: number, text: string) {
  applyLocal([upsert('blocks', b.id, { content: { ...parseContent(b), text, level } })]);
}
