// Block model for notes + a Markdown → blocks converter (used by the v1 migration and paste/import).
import { uuidv7 } from './ids.ts';
import { keysBetween } from './order.ts';

export type BlockType =
  | 'paragraph' | 'heading' | 'bullet' | 'numbered' | 'quote' | 'code' | 'divider'
  | 'task' | 'event' | 'note_link' | 'image' | 'file' | 'audio' | 'callout' | 'toggle';

export interface Block {
  id: string;
  parentId: string | null;
  ord: string;
  type: BlockType;
  /** text: Markdown inline formatting (bold, italic, links, code) kept as-is. */
  content: { text?: string; level?: number; lang?: string; checked?: boolean; [k: string]: unknown };
  refType?: 'task' | 'event' | 'note' | 'attachment' | null;
  refId?: string | null;
}

/** A checklist line found while converting; the caller turns it into a real task row. */
export interface TaskRef { blockId: string; taskId: string | null; text: string; done: boolean; line: number }

const TASK_RE = /^(\s*)([-*+]|\d+[.)])\s+\[([ xX])\](?:\s(.*))?$/;
const BULLET_RE = /^(\s*)([-*+])\s+(.*)$/;
const NUM_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const ID_RE = /\s*\^([A-Za-z0-9-]+)\s*$/;
const width = (s: string) => s.replace(/\t/g, '    ').length;

export interface ConvertOptions {
  newId?: () => string;
  /** Drop a leading `# Title` heading when it equals the note title. */
  title?: string;
}

export function markdownToBlocks(md: string, opts: ConvertOptions = {}): { blocks: Block[]; tasks: TaskRef[] } {
  const newId = opts.newId ?? uuidv7;
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  type Draft = Omit<Block, 'ord'> & { depth: number };
  const drafts: Draft[] = [];
  const tasks: TaskRef[] = [];
  const stack: { width: number; id: string }[] = []; // list nesting
  let para: string[] = [];

  const flush = () => {
    if (!para.length) return;
    drafts.push({ id: newId(), parentId: null, depth: 0, type: 'paragraph', content: { text: para.join('\n') } });
    para = [];
  };
  const listParent = (w: number) => {
    while (stack.length && stack[stack.length - 1].width >= w) stack.pop();
    return stack.length ? stack[stack.length - 1].id : null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/);
    if (fence) {
      flush(); stack.length = 0;
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*(```|~~~)\s*$/.test(lines[i]); i++) body.push(lines[i]);
      drafts.push({ id: newId(), parentId: null, depth: 0, type: 'code', content: { text: body.join('\n'), lang: fence[2] || undefined } });
      continue;
    }
    if (!line.trim()) { flush(); continue; }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flush(); stack.length = 0;
      const text = h[2].trim();
      if (drafts.length === 0 && opts.title !== undefined && h[1].length === 1 && text === opts.title.trim()) continue;
      drafts.push({ id: newId(), parentId: null, depth: 0, type: 'heading', content: { text, level: Math.min(h[1].length, 3) } });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); stack.length = 0; drafts.push({ id: newId(), parentId: null, depth: 0, type: 'divider', content: {} }); continue; }

    const tm = line.match(TASK_RE);
    if (tm) {
      flush();
      const w = width(tm[1]);
      const parentId = listParent(w);
      const id = newId();
      stack.push({ width: w, id });
      const raw = tm[4] ?? '';
      tasks.push({ blockId: id, taskId: raw.match(ID_RE)?.[1] ?? null, text: raw.replace(ID_RE, '').trim(), done: tm[3] !== ' ', line: i });
      drafts.push({ id, parentId, depth: stack.length - 1, type: 'task', content: {}, refType: 'task', refId: null });
      continue;
    }
    const bm = line.match(BULLET_RE) ?? line.match(NUM_RE);
    if (bm) {
      flush();
      const w = width(bm[1]);
      const parentId = listParent(w);
      const id = newId();
      stack.push({ width: w, id });
      const numbered = /^\d+$/.test(bm[2]);
      drafts.push({ id, parentId, depth: stack.length - 1, type: numbered ? 'numbered' : 'bullet', content: { text: bm[3] } });
      continue;
    }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      flush(); stack.length = 0;
      const prev = drafts[drafts.length - 1];
      if (prev?.type === 'quote' && i > 0 && /^\s*>/.test(lines[i - 1])) prev.content.text += '\n' + q[1];
      else drafts.push({ id: newId(), parentId: null, depth: 0, type: 'quote', content: { text: q[1] } });
      continue;
    }
    const img = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
    if (img) {
      flush(); stack.length = 0;
      const att = img[2].match(/^attachment:(.+)$/);
      drafts.push({ id: newId(), parentId: null, depth: 0, type: 'image', content: { alt: img[1], src: att ? undefined : img[2] }, refType: att ? 'attachment' : null, refId: att?.[1] ?? null });
      continue;
    }
    // Indented continuation of a list item stays in that item.
    if (/^\s+\S/.test(line) && stack.length && drafts.length) {
      const last = drafts[drafts.length - 1];
      if (last.type === 'bullet' || last.type === 'numbered') { last.content.text += '\n' + line.trim(); continue; }
    }
    stack.length = 0;
    para.push(line);
  }
  flush();

  // Ordering keys per parent.
  const byParent = new Map<string | null, Draft[]>();
  for (const d of drafts) {
    const arr = byParent.get(d.parentId) ?? [];
    arr.push(d); byParent.set(d.parentId, arr);
  }
  const ords = new Map<string, string>();
  for (const arr of byParent.values()) {
    const keys = keysBetween(null, null, arr.length);
    arr.forEach((d, i) => ords.set(d.id, keys[i]));
  }
  const blocks: Block[] = drafts.map(({ depth: _d, ...b }) => ({ ...b, ord: ords.get(b.id)! }));
  return { blocks, tasks };
}

/** Plain text of a block tree, for search indexing and previews. */
export function blocksToText(blocks: Pick<Block, 'type' | 'content'>[]): string {
  return blocks.map((b) => (typeof b.content.text === 'string' ? b.content.text : '')).filter(Boolean).join('\n');
}

/** Block tree → Markdown (notes export, AI context, `brain.note` node). */
export function blocksToMarkdown(blocks: Block[], resolveTask?: (id: string) => { title: string; done: boolean } | null): string {
  const kids = new Map<string | null, Block[]>();
  for (const b of blocks) { const a = kids.get(b.parentId) ?? []; a.push(b); kids.set(b.parentId, a); }
  for (const a of kids.values()) a.sort((x, y) => (x.ord < y.ord ? -1 : x.ord > y.ord ? 1 : 0));
  const out: string[] = [];
  const group = (t: BlockType) => (t === 'bullet' || t === 'numbered' || t === 'task' ? 'list' : t === 'paragraph' ? 'para' : t);
  let prevTop: string | null = null;
  const walk = (parent: string | null, depth: number) => {
    let n = 0;
    for (const b of kids.get(parent) ?? []) {
      const pad = '  '.repeat(depth);
      const text = String(b.content.text ?? '');
      if (depth === 0) {
        const g = group(b.type);
        if (prevTop !== null && (g !== prevTop || g === 'para' || g === 'heading')) out.push('');
        prevTop = g;
      }
      switch (b.type) {
        case 'heading': out.push(`${'#'.repeat(Number(b.content.level) || 1)} ${text}`); break;
        case 'bullet': out.push(`${pad}- ${text.replace(/\n/g, `\n${pad}  `)}`); break;
        case 'numbered': out.push(`${pad}${++n}. ${text}`); break;
        case 'task': {
          const t = b.refId && resolveTask ? resolveTask(b.refId) : null;
          out.push(`${pad}- [${t?.done || b.content.checked ? 'x' : ' '}] ${t?.title ?? text}`);
          break;
        }
        case 'quote': out.push(...text.split('\n').map((l) => `> ${l}`)); break;
        case 'code': out.push('```' + (b.content.lang ?? ''), text, '```'); break;
        case 'divider': out.push('---'); break;
        case 'image': out.push(`![${b.content.alt ?? ''}](${b.refId ? `attachment:${b.refId}` : b.content.src ?? ''})`); break;
        default: if (text) out.push(`${pad}${text}`);
      }
      walk(b.id, depth + 1);
    }
  };
  walk(null, 0);
  return out.join('\n').trim() + '\n';
}
