// Markdown conventions for the second brain — Obsidian-compatible:
//   - [ ] Pagar boleto ⏫ 📅 2026-12-05 (@2026-12-05 09:00) 🔁 every month ^t-a1b2c3
//     - [ ] sub-item (indentation = nesting)
// `^t-…` is a block-ref that gives each task a stable id; the app hides it while editing.
import { randomBytes } from 'node:crypto';
import { localStamp, normalizeRepeat, parseLocalStamp, parseWhen, stepOnce, ymd } from './dates.ts';

export interface ParsedTask {
  id: string;
  parentId: string | null;
  depth: number;
  ord: number;
  line: number;
  text: string;
  done: boolean;
  due: string | null;       // YYYY-MM-DD
  remindAt: string | null;  // ISO (UTC)
  remindLocal: string | null; // YYYY-MM-DD HH:mm as written
  priority: number;         // -2..3
  repeat: string | null;
  doneAt: string | null;    // YYYY-MM-DD
}

const TASK_RE = /^(\s*)([-*+]|\d+[.)])\s+\[([ xX])\](?:\s(.*))?$/;
const ID_RE = /\s*\^([A-Za-z0-9-]+)\s*$/;
const REMIND_RE = /\(@([^)]+)\)/;
const DUE_RE = /📅\s*(\d{4}-\d{2}-\d{2})/u;
const DONE_RE = /✅\s*(\d{4}-\d{2}-\d{2})/u;
const REPEAT_RE = /🔁\s*([^📅⏳🛫✅➕🔺⏫🔼🔽⏬(^]+)/u;
const OTHER_DATES_RE = /(?:⏳|🛫|➕)\s*\d{4}-\d{2}-\d{2}/gu;
const PRIORITIES: [string, number][] = [['🔺', 3], ['⏫', 2], ['🔼', 1], ['🔽', -1], ['⏬', -2]];

export const newTaskId = () => 't-' + randomBytes(4).toString('hex').slice(0, 6);

const indentWidth = (s: string) => s.replace(/\t/g, '    ').length;

export interface ParseOptions { now?: Date; defaultTime?: string; assignIds?: boolean }

/**
 * Parses every checklist line. With `assignIds` (default), lines without an id get `^t-…`,
 * duplicated ids are regenerated and natural reminders like `(@amanhã 9h)` are rewritten to
 * `(@YYYY-MM-DD HH:mm)`. Returns the (possibly) rewritten body.
 */
export function parseTasks(body: string, opts: ParseOptions = {}): { body: string; tasks: ParsedTask[]; changed: boolean } {
  const now = opts.now ?? new Date();
  const defaultTime = opts.defaultTime ?? '09:00';
  const assign = opts.assignIds !== false;
  const lines = body.split('\n');
  const tasks: ParsedTask[] = [];
  const seen = new Set<string>();
  const stack: { width: number; id: string }[] = [];
  let inFence = false;
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = line.match(TASK_RE);
    if (!m) {
      // Headings / unindented prose break the nesting chain.
      if (/^\S/.test(line) && !/^([-*+]|\d+[.)])\s/.test(line)) stack.length = 0;
      continue;
    }
    let content = m[4] ?? '';

    // Natural reminder → canonical stamp.
    const rm = content.match(REMIND_RE);
    let remindLocal: string | null = null;
    let remindAt: string | null = null;
    if (rm) {
      const when = parseLocalStamp(rm[1], defaultTime) ?? parseWhen(rm[1], now, defaultTime);
      if (when) {
        remindLocal = localStamp(when);
        remindAt = when.toISOString();
        if (assign && rm[1].trim() !== remindLocal) { content = content.replace(rm[0], `(@${remindLocal})`); changed = true; }
      }
    }

    let id = content.match(ID_RE)?.[1] ?? null;
    const text0 = content.replace(ID_RE, '');
    if (assign && text0.trim() && (!id || seen.has(id))) {
      id = newTaskId();
      content = text0.replace(/\s+$/, '') + ` ^${id}`;
      changed = true;
    }
    if (content !== (m[4] ?? '')) lines[i] = line = `${m[1]}${m[2]} [${m[3]}] ${content}`;
    if (!id) continue; // empty item without id (still typing)
    seen.add(id);

    const width = indentWidth(m[1]);
    while (stack.length && stack[stack.length - 1].width >= width) stack.pop();
    const parentId = stack.length ? stack[stack.length - 1].id : null;
    stack.push({ width, id });

    const repeat = normalizeRepeat(content.match(REPEAT_RE)?.[1]?.trim());
    let priority = 0;
    for (const [e, v] of PRIORITIES) if (content.includes(e)) { priority = v; break; }

    tasks.push({
      id, parentId, depth: stack.length - 1, ord: tasks.length, line: i,
      text: cleanText(content),
      done: m[3] !== ' ',
      due: content.match(DUE_RE)?.[1] ?? null,
      remindAt, remindLocal, priority, repeat,
      doneAt: content.match(DONE_RE)?.[1] ?? null,
    });
  }
  return { body: changed ? lines.join('\n') : body, tasks, changed };
}

/** Task text without metadata markers. */
export function cleanText(content: string): string {
  let s = content.replace(ID_RE, '').replace(REMIND_RE, '').replace(DUE_RE, '').replace(DONE_RE, '')
    .replace(REPEAT_RE, '').replace(OTHER_DATES_RE, '');
  for (const [e] of PRIORITIES) s = s.split(e).join('');
  return s.replace(/\s+/g, ' ').trim();
}

function findTaskLine(lines: string[], id: string): number {
  const re = new RegExp(`\\^${id.replace(/[-]/g, '\\-')}\\s*$`);
  return lines.findIndex((l) => TASK_RE.test(l) && re.test(l));
}

/**
 * Toggles a task. Completing a repeating task (🔁 with a 📅 or reminder) inserts the next
 * occurrence above it, like the Obsidian Tasks plugin.
 */
export function toggleTask(body: string, id: string, done?: boolean, now = new Date()): { body: string; done: boolean; nextId?: string } {
  const lines = body.split('\n');
  const i = findTaskLine(lines, id);
  if (i < 0) throw new Error('Tarefa não encontrada na nota');
  const m = lines[i].match(TASK_RE)!;
  const isDone = m[3] !== ' ';
  const target = done ?? !isDone;
  if (target === isDone) return { body, done: isDone };
  let content = m[4] ?? '';
  let nextId: string | undefined;
  if (target) {
    const repeat = normalizeRepeat(content.match(REPEAT_RE)?.[1]?.trim());
    const due = content.match(DUE_RE)?.[1];
    const rem = content.match(REMIND_RE)?.[1];
    if (repeat && (due || rem) && ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'].includes(repeat)) {
      nextId = newTaskId();
      let next = content.replace(ID_RE, '');
      if (due) next = next.replace(DUE_RE, `📅 ${ymd(stepOnce(repeat, parseLocalStamp(due)!))}`);
      if (rem) { const d = parseLocalStamp(rem); if (d) next = next.replace(REMIND_RE, `(@${localStamp(stepOnce(repeat, d))})`); }
      lines.splice(i, 0, `${m[1]}${m[2]} [ ] ${next.replace(/\s+$/, '')} ^${nextId}`);
    }
    const idm = content.match(ID_RE);
    content = content.replace(ID_RE, '').replace(/\s+$/, '') + ` ✅ ${ymd(now)}` + (idm ? ` ^${idm[1]}` : '');
  } else {
    content = content.replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/u, '');
  }
  const at = nextId ? i + 1 : i;
  lines[at] = `${m[1]}${m[2]} [${target ? 'x' : ' '}] ${content}`;
  return { body: lines.join('\n'), done: target, nextId };
}

/** Sets (or clears, with null) the `(@…)` reminder of a task line. */
export function setTaskReminder(body: string, id: string, when: Date | null): string {
  const lines = body.split('\n');
  const i = findTaskLine(lines, id);
  if (i < 0) throw new Error('Tarefa não encontrada na nota');
  const m = lines[i].match(TASK_RE)!;
  let content = (m[4] ?? '').replace(/\s*\(@[^)]+\)/, '');
  if (when) {
    const idm = content.match(ID_RE);
    content = content.replace(ID_RE, '').replace(/\s+$/, '') + ` (@${localStamp(when)})` + (idm ? ` ^${idm[1]}` : '');
  }
  lines[i] = `${m[1]}${m[2]} [${m[3]}] ${content}`;
  return lines.join('\n');
}

const leading = (s: string) => s.match(/^\s*/)![0];

/** [start, end) of a task line plus every following line nested deeper than it (its sub-items). */
function blockRange(lines: string[], i: number): [number, number] {
  const width = indentWidth(leading(lines[i]));
  let end = i + 1;
  while (end < lines.length && lines[end].trim() && indentWidth(leading(lines[end])) > width) end++;
  return [i, end];
}

/** Removes a task (with its sub-items) from the body; the block comes back de-indented. */
export function extractTaskBlock(body: string, id: string): { body: string; block: string[]; ids: string[] } {
  const lines = body.split('\n');
  const i = findTaskLine(lines, id);
  if (i < 0) throw new Error('Tarefa não encontrada na nota');
  const [s, e] = blockRange(lines, i);
  const strip = leading(lines[i]).length;
  const block = lines.slice(s, e).map((l) => l.slice(Math.min(strip, leading(l).length)));
  const ids = block.filter((l) => TASK_RE.test(l)).map((l) => l.match(ID_RE)?.[1]).filter((x): x is string => !!x);
  lines.splice(s, e - s);
  return { body: lines.join('\n'), block, ids };
}

/**
 * Inserts a (de-indented) task block before the task `beforeId`, as its sibling, or — without
 * `beforeId` — after the last top-level checklist block of the note (or at the end).
 */
export function insertTaskBlock(body: string, block: string[], beforeId?: string | null): string {
  const lines = body.split('\n');
  if (beforeId) {
    const j = findTaskLine(lines, beforeId);
    if (j < 0) throw new Error('Tarefa de destino não encontrada na nota');
    const ind = leading(lines[j]);
    lines.splice(j, 0, ...block.map((l) => (l ? ind + l : l)));
    return lines.join('\n');
  }
  let last = -1;
  for (let k = 0; k < lines.length; k++) if (TASK_RE.test(lines[k])) last = k;
  if (last < 0) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) lines.push('');
    lines.push(...block);
    return lines.join('\n') + '\n';
  }
  // Climb to the top-level task this last line belongs to, then go past its block.
  let root = last;
  for (let k = last - 1; k >= 0 && indentWidth(leading(lines[root])) > 0; k--) {
    if (!lines[k].trim()) break;
    if (TASK_RE.test(lines[k]) && indentWidth(leading(lines[k])) < indentWidth(leading(lines[root]))) root = k;
  }
  const at = blockRange(lines, root)[1];
  const ind = leading(lines[root]);
  lines.splice(at, 0, ...block.map((l) => (l ? ind + l : l)));
  return lines.join('\n');
}

/** Targets of `[[wikilinks]]` / `![[embeds]]` (without heading/block/alias parts). */
export function extractLinks(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g)) out.add(m[1].trim());
  return [...out];
}

/** `#tags` in the body (not headings, not inside code). */
export function extractTags(body: string): string[] {
  const out = new Set<string>();
  const noCode = body.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  for (const m of noCode.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) if (!/^\d+$/.test(m[1])) out.add(m[1]);
  return [...out];
}

/** Title from the first heading or first non-empty line. */
export function deriveTitle(body: string): string {
  for (const l of body.split('\n')) {
    const t = l.replace(/^#+\s*/, '').replace(TASK_RE, '$4').replace(/^[-*+>]\s+/, '').replace(ID_RE, '').replace(/[*_`~]/g, '').trim();
    if (t) return t.slice(0, 80);
  }
  return 'Sem título';
}
