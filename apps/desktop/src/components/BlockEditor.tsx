// Notion-style block editor over the `blocks` table. Each block is its own contenteditable, so
// edits from another device only touch the blocks that changed. Inline Markdown (bold, links…)
// stays as text; structure (headings, lists, tasks, quotes, code, media) is the block type.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripVertical, Plus, Heading1, Heading2, Heading3, List, ListOrdered, CheckSquare, Quote, Code, Minus, Type, Lightbulb, Mic, Image as ImageIcon, ChevronRight } from 'lucide-react';
import { keyBetween, upsert, remove, uuidv7, type Mutation } from '@talos/core';
import { byId, json, mutate, ordCmp, rows, useData } from '../lib/store.ts';
import { blocksOf, newTaskMutations, toggleTask, type Block, type Task, type Attachment } from '../lib/data.ts';
import { fileUrl, uploadFile } from '../lib/api.ts';
import { Checkbox } from './ui.tsx';
import { native } from '../lib/native.ts';
import { ui } from '../lib/ui-state.ts';

type Content = { text?: string; level?: number; lang?: string; checked?: boolean; emoji?: string; collapsed?: boolean };
const C = (b: Block): Content => json<Content>(b.content, {});
const isText = (t: string) => !['divider', 'image', 'audio', 'file', 'event', 'note_link'].includes(t);

const SLASH: { type: string; label: string; icon: any; level?: number; hint: string }[] = [
  { type: 'paragraph', label: 'Texto', icon: Type, hint: '' },
  { type: 'heading', level: 1, label: 'Título 1', icon: Heading1, hint: '#' },
  { type: 'heading', level: 2, label: 'Título 2', icon: Heading2, hint: '##' },
  { type: 'heading', level: 3, label: 'Título 3', icon: Heading3, hint: '###' },
  { type: 'bullet', label: 'Lista', icon: List, hint: '-' },
  { type: 'numbered', label: 'Lista numerada', icon: ListOrdered, hint: '1.' },
  { type: 'task', label: 'Tarefa', icon: CheckSquare, hint: '[]' },
  { type: 'toggle', label: 'Alternável', icon: ChevronRight, hint: '>>' },
  { type: 'quote', label: 'Citação', icon: Quote, hint: '>' },
  { type: 'callout', label: 'Destaque', icon: Lightbulb, hint: '!' },
  { type: 'code', label: 'Código', icon: Code, hint: '```' },
  { type: 'divider', label: 'Divisor', icon: Minus, hint: '---' },
  { type: 'image', label: 'Imagem', icon: ImageIcon, hint: '' },
  { type: 'audio', label: 'Gravar áudio', icon: Mic, hint: '' },
];

let pendingFocus: { id: string; at: 'start' | 'end' | number } | null = null;
function placeCaret(el: HTMLElement, at: 'start' | 'end' | number) {
  el.focus();
  const sel = getSelection(); if (!sel) return;
  const range = document.createRange();
  const node = el.firstChild ?? el;
  const len = node.textContent?.length ?? 0;
  const pos = at === 'start' ? 0 : at === 'end' ? len : Math.min(at, len);
  try { range.setStart(node, node === el ? 0 : pos); } catch { range.selectNodeContents(el); range.collapse(false); }
  range.collapse(true); sel.removeAllRanges(); sel.addRange(range);
}
function caretOffset(el: HTMLElement) {
  const sel = getSelection(); if (!sel || !sel.rangeCount) return 0;
  const r = sel.getRangeAt(0).cloneRange(); r.selectNodeContents(el); r.setEnd(sel.getRangeAt(0).endContainer, sel.getRangeAt(0).endOffset);
  return r.toString().length;
}

export function BlockEditor({ noteId, onRecord }: { noteId: string; onRecord?: (blockId: string) => void }) {
  const all = useData(() => blocksOf(noteId), [noteId]);
  // "Ir para a linha" from a task row: scroll to the block that holds the task and flash it.
  useEffect(() => {
    const reveal = () => {
      const taskId = (window as any).__talosRevealTask; if (!taskId) return;
      const b = blocksOf(noteId).find((x) => x.ref_type === 'task' && x.ref_id === taskId); if (!b) return;
      (window as any).__talosRevealTask = null;
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-block="${b.id}"]`); if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        placeCaret(el, 'end');
        const row = el.closest('.blk'); row?.classList.remove('flash'); void (row as HTMLElement | null)?.offsetWidth; row?.classList.add('flash');
      });
    };
    reveal();
    window.addEventListener('note:reveal', reveal);
    return () => window.removeEventListener('note:reveal', reveal);
  }, [noteId, all.length > 0]);
  const [slash, setSlash] = useState<{ id: string; x: number; y: number; q: string; sel: number } | null>(null);
  const tree = (parent: string | null): Block[] => all.filter((b) => (b.parent_id ?? null) === parent).sort(ordCmp);
  // Visible order (depth-first, skipping collapsed toggles) for arrow-key navigation.
  const flat: Block[] = [];
  const walk = (p: string | null) => { for (const b of tree(p)) { flat.push(b); if (!(b.type === 'toggle' && C(b).collapsed)) walk(b.id); } };
  walk(null);

  // Ensure a note always has at least one block to type in.
  useEffect(() => {
    if (all.length === 0) mutate([upsert('blocks', uuidv7(), { note_id: noteId, parent_id: null, ord: keyBetween(null, null), type: 'paragraph', content: '{"text":""}', ref_type: null, ref_id: null })]);
  }, [all.length, noteId]);

  const api: EditorApi = {
    flat, tree,
    insertAfter(b, type = 'paragraph', text = '', extra = {}) {
      const sibs = tree(b.parent_id ?? null);
      const next = sibs[sibs.findIndex((s) => s.id === b.id) + 1];
      const id = uuidv7();
      const ms: Mutation[] = [];
      let ref_type: string | null = null, ref_id: string | null = null;
      if (type === 'task') { const t = newTaskMutations({ title: text, noteId }); ms.push(...t.ms); ref_type = 'task'; ref_id = t.id; }
      ms.push(upsert('blocks', id, { note_id: noteId, parent_id: b.parent_id ?? null, ord: keyBetween(b.ord, next?.ord ?? null), type, content: JSON.stringify({ text, ...extra }), ref_type, ref_id }));
      pendingFocus = { id, at: 'start' };
      mutate(ms);
      return id;
    },
    setType(b, type, extra = {}) {
      const c = C(b);
      const ms: Mutation[] = [];
      let ref: Record<string, unknown> = {};
      if (type === 'task' && b.type !== 'task') { const t = newTaskMutations({ title: c.text ?? '', noteId }); ms.push(...t.ms); ref = { ref_type: 'task', ref_id: t.id }; }
      if (b.type === 'task' && type !== 'task' && b.ref_id) { ms.push(remove('tasks', b.ref_id)); ref = { ref_type: null, ref_id: null }; }
      ms.push(upsert('blocks', b.id, { type, content: JSON.stringify({ ...c, ...extra }), ...ref }));
      pendingFocus = { id: b.id, at: 'end' };
      mutate(ms);
    },
    remove(b, focusPrev = true) {
      const i = flat.findIndex((x) => x.id === b.id);
      const prev = flat[i - 1];
      const ms: Mutation[] = [remove('blocks', b.id)];
      if (b.type === 'task' && b.ref_id) ms.push(remove('tasks', b.ref_id));
      for (const ch of tree(b.id)) ms.push(upsert('blocks', ch.id, { parent_id: b.parent_id ?? null }));
      if (focusPrev && prev) pendingFocus = { id: prev.id, at: 'end' };
      mutate(ms);
    },
    mergeUp(b, text) {
      const i = flat.findIndex((x) => x.id === b.id);
      const prev = flat[i - 1];
      if (!prev || !isText(prev.type)) { if (!text) api.remove(b); return; }
      const pc = C(prev);
      const at = (pc.text ?? '').length;
      pendingFocus = { id: prev.id, at };
      const ms: Mutation[] = [upsert('blocks', prev.id, { content: JSON.stringify({ ...pc, text: (pc.text ?? '') + text }) }), remove('blocks', b.id)];
      if (b.type === 'task' && b.ref_id) ms.push(remove('tasks', b.ref_id));
      for (const ch of tree(b.id)) ms.push(upsert('blocks', ch.id, { parent_id: prev.id }));
      mutate(ms);
    },
    indent(b) {
      const sibs = tree(b.parent_id ?? null);
      const prev = sibs[sibs.findIndex((s) => s.id === b.id) - 1];
      if (!prev) return;
      const kids = tree(prev.id);
      pendingFocus = { id: b.id, at: 'end' };
      mutate([upsert('blocks', b.id, { parent_id: prev.id, ord: keyBetween(kids.at(-1)?.ord ?? null, null) })]);
    },
    outdent(b) {
      if (!b.parent_id) return;
      const parent = all.find((x) => x.id === b.parent_id);
      if (!parent) return;
      const sibs = tree(parent.parent_id ?? null);
      const next = sibs[sibs.findIndex((s) => s.id === parent.id) + 1];
      pendingFocus = { id: b.id, at: 'end' };
      mutate([upsert('blocks', b.id, { parent_id: parent.parent_id ?? null, ord: keyBetween(parent.ord, next?.ord ?? null) })]);
    },
    focus(i, at) { const b = flat[i]; if (!b) return; const el = document.querySelector<HTMLElement>(`[data-block="${b.id}"]`); if (el) placeCaret(el, at); },
    openSlash(b, el) { const r = el.getBoundingClientRect(); setSlash({ id: b.id, x: r.left, y: r.bottom + 4, q: '', sel: 0 }); },
    slash, setSlash,
    record: onRecord,
    noteId,
  };

  const slashItems = slash ? SLASH.filter((s) => s.label.toLowerCase().includes(slash.q.toLowerCase())) : [];
  const applySlash = (item: typeof SLASH[number]) => {
    const b = all.find((x) => x.id === slash!.id);
    setSlash(null);
    if (!b) return;
    const el = document.querySelector<HTMLElement>(`[data-block="${b.id}"]`);
    const text = (el?.textContent ?? '').replace(/\/[^/]*$/, '');
    if (el) el.textContent = text;
    mutate([upsert('blocks', b.id, { content: JSON.stringify({ ...C(b), text }) })]).then(() => {
      const fresh = byId<Block>('blocks', b.id)!;
      if (item.type === 'audio') { const id = api.insertAfter(fresh, 'audio', ''); onRecord?.(id); if (!text) api.remove(fresh, false); }
      else if (item.type === 'image') pickImage(fresh, api);
      else if (item.type === 'divider') { api.insertAfter(fresh, 'divider'); }
      else api.setType(fresh, item.type, item.level ? { level: item.level } : {});
    });
  };

  return (
    <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (flat.length && dropImages(e, flat.at(-1)!, api)) e.preventDefault(); }}>
      {tree(null).map((b) => <BlockView key={b.id} b={b} api={api} depth={0} />)}
      <div style={{ height: 80, cursor: 'text' }} onClick={() => { const last = flat.at(-1); if (last && isText(last.type) && !(C(last).text ?? '')) api.focus(flat.length - 1, 'end'); else if (last) api.insertAfter(tree(null).at(-1)!); }} />
      {slash && slashItems.length > 0 && (
        <div className="popover slash" style={{ left: slash.x, top: Math.min(slash.y, innerHeight - 330) }} onMouseDown={(e) => e.preventDefault()}>
          {slashItems.map((s, i) => <button key={s.label} className={`menu-item ${i === slash.sel ? 'sel' : ''}`} onClick={() => applySlash(s)}><s.icon />{s.label}<span className="faint" style={{ marginLeft: 'auto', fontSize: 11 }}>{s.hint}</span></button>)}
        </div>
      )}
      <SlashKeys slash={slash} setSlash={setSlash} items={slashItems} apply={applySlash} />
    </div>
  );
}

function SlashKeys({ slash, setSlash, items, apply }: { slash: any; setSlash: any; items: typeof SLASH; apply: (i: typeof SLASH[number]) => void }) {
  useEffect(() => {
    if (!slash) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setSlash({ ...slash, sel: (slash.sel + 1) % Math.max(1, items.length) }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setSlash({ ...slash, sel: (slash.sel - 1 + items.length) % Math.max(1, items.length) }); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (items[slash.sel]) apply(items[slash.sel]); }
      else if (e.key === 'Escape') { e.preventDefault(); setSlash(null); }
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [slash, items]);
  return null;
}

interface EditorApi {
  flat: Block[]; tree: (p: string | null) => Block[];
  insertAfter: (b: Block, type?: string, text?: string, extra?: Content) => string;
  setType: (b: Block, type: string, extra?: Content) => void;
  remove: (b: Block, focusPrev?: boolean) => void;
  mergeUp: (b: Block, text: string) => void;
  indent: (b: Block) => void; outdent: (b: Block) => void;
  focus: (i: number, at: 'start' | 'end' | number) => void;
  openSlash: (b: Block, el: HTMLElement) => void;
  slash: { id: string; q: string } | null; setSlash: (s: any) => void;
  record?: (blockId: string) => void;
  noteId: string;
}

const SHORTCUTS: [RegExp, string, Content?][] = [
  [/^#\s$/, 'heading', { level: 1 }], [/^##\s$/, 'heading', { level: 2 }], [/^###\s$/, 'heading', { level: 3 }],
  [/^[-*]\s$/, 'bullet'], [/^1[.)]\s$/, 'numbered'], [/^\[\s?\]\s$/, 'task'], [/^>\s$/, 'quote'], [/^>>\s$/, 'toggle'], [/^!\s$/, 'callout'], [/^```$/, 'code'],
];

function BlockView({ b, api, depth }: { b: Block; api: EditorApi; depth: number }) {
  const c = C(b);
  const kids = api.tree(b.id);
  const collapsed = b.type === 'toggle' && c.collapsed;
  return (
    <>
      <BlockLine b={b} c={c} api={api} depth={depth} />
      {!collapsed && kids.length > 0 && <div style={{ marginLeft: 24 }}>{kids.map((k) => <BlockView key={k.id} b={k} api={api} depth={depth + 1} />)}</div>}
    </>
  );
}

function BlockLine({ b, c, api }: { b: Block; c: Content; api: EditorApi; depth: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<any>(null);
  const task = b.type === 'task' && b.ref_id ? byId<Task>('tasks', b.ref_id) : undefined;
  const text = task ? task.title : c.text ?? '';

  // Uncontrolled contenteditable: only overwrite when not focused (remote edits) or on mount.
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    if (document.activeElement !== el && el.textContent !== text) el.textContent = text;
  }, [text]);
  useLayoutEffect(() => {
    if (pendingFocus?.id === b.id && ref.current) { placeCaret(ref.current, pendingFocus.at); pendingFocus = null; }
  });

  const save = (val: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const ms: Mutation[] = [upsert('blocks', b.id, { content: JSON.stringify({ ...c, text: val }) })];
      if (task) ms.push(upsert('tasks', task.id, { title: val }));
      mutate(ms);
    }, 350);
  };

  const onInput = () => {
    const el = ref.current!; const val = el.textContent ?? '';
    if (b.type === 'paragraph' || b.type === 'bullet' || b.type === 'numbered') {
      for (const [re, type, extra] of SHORTCUTS) if (re.test(val) && type !== b.type) { el.textContent = ''; clearTimeout(timer.current); mutate([upsert('blocks', b.id, { content: JSON.stringify({ ...c, text: '' }) })]).then(() => api.setType({ ...b, content: JSON.stringify({ ...c, text: '' }) }, type, extra)); return; }
      if (val === '---') { el.textContent = ''; api.setType(b, 'divider'); return; }
    }
    const m = val.match(/(?:^|\s)\/([\p{L}\d ]*)$/u);
    if (m) { if (!api.slash) api.openSlash(b, el); else api.setSlash({ ...api.slash, q: m[1] }); }
    else if (api.slash) api.setSlash(null);
    save(val);
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (api.slash && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) return;
    const el = ref.current!; const val = el.textContent ?? ''; const off = caretOffset(el);
    const idx = api.flat.findIndex((x) => x.id === b.id);
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      if (!val && ['bullet', 'numbered', 'task', 'quote', 'callout', 'toggle'].includes(b.type)) { if (b.parent_id) api.outdent(b); else api.setType(b, 'paragraph'); return; }
      const before = val.slice(0, off), after = val.slice(off);
      el.textContent = before; clearTimeout(timer.current);
      const ms: Mutation[] = [upsert('blocks', b.id, { content: JSON.stringify({ ...c, text: before }) })];
      if (task) ms.push(upsert('tasks', task.id, { title: before }));
      mutate(ms);
      const nextType = ['bullet', 'numbered', 'task'].includes(b.type) ? b.type : 'paragraph';
      if (b.type === 'toggle' && !c.collapsed) {
        // new line goes inside the toggle
        const kids = api.tree(b.id); const id = uuidv7(); pendingFocus = { id, at: 'start' };
        mutate([upsert('blocks', id, { note_id: b.note_id, parent_id: b.id, ord: keyBetween(null, kids[0]?.ord ?? null), type: 'paragraph', content: JSON.stringify({ text: after }), ref_type: null, ref_id: null })]);
      } else api.insertAfter(b, nextType, after);
    } else if (e.key === 'Backspace' && off === 0 && getSelection()?.isCollapsed) {
      e.preventDefault();
      if (b.type !== 'paragraph') api.setType(b, 'paragraph');
      else if (b.parent_id) api.outdent(b);
      else if (idx > 0) api.mergeUp(b, val);
    } else if (e.key === 'Tab') {
      e.preventDefault(); clearTimeout(timer.current); mutate([upsert('blocks', b.id, { content: JSON.stringify({ ...c, text: val }) })]);
      e.shiftKey ? api.outdent(b) : api.indent(b);
    } else if (e.key === 'ArrowUp' && off === 0) { e.preventDefault(); api.focus(idx - 1, 'end'); }
    else if (e.key === 'ArrowDown' && off === val.length) { e.preventDefault(); api.focus(idx + 1, 'start'); }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (imgs.length) { e.preventDefault(); void uploadImages(imgs, b, api); return; }
    const t = e.clipboardData.getData('text/plain');
    if (t.includes('\n')) {
      // Multi-line paste becomes Markdown blocks.
      e.preventDefault();
      import('@talos/core').then(({ markdownToBlocks }) => {
        const { blocks } = markdownToBlocks(t);
        const sibs = api.tree(b.parent_id ?? null); const next = sibs[sibs.findIndex((s) => s.id === b.id) + 1];
        let prev = b.ord; const ms: Mutation[] = [];
        const top = blocks.filter((x) => !x.parentId);
        for (const nb of blocks) {
          const ord = nb.parentId ? nb.ord : (prev = keyBetween(prev, next?.ord ?? null));
          let ref: Record<string, unknown> = { ref_type: null, ref_id: null };
          if (nb.type === 'task') { const tm = newTaskMutations({ title: nb.content.text ?? '', noteId: b.note_id }); ms.push(...tm.ms); ref = { ref_type: 'task', ref_id: tm.id }; if (nb.content.checked) ms.push(upsert('tasks', tm.id, { status: 'done', completed_at: new Date().toISOString() })); }
          ms.push(upsert('blocks', nb.id, { note_id: b.note_id, parent_id: nb.parentId ?? b.parent_id ?? null, ord, type: nb.type, content: JSON.stringify(nb.content), ...ref }));
        }
        if (top.length) pendingFocus = { id: top.at(-1)!.id, at: 'end' };
        if (!(el().textContent ?? '')) ms.push(remove('blocks', b.id));
        mutate(ms);
      });
    }
  };
  const el = () => ref.current!;

  const handle = (
    <div className="handle">
      <button title="Adicionar abaixo" onClick={() => api.insertAfter(b)}><Plus size={14} /></button>
      <button title="Arraste para mover" draggable onDragStart={(e) => e.dataTransfer.setData('text/block', b.id)}><GripVertical size={14} /></button>
    </div>
  );
  const dropProps = {
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/block') || e.dataTransfer.types.includes('Files')) e.preventDefault(); },
    onDrop: (e: React.DragEvent) => {
      // Images dropped from Finder/Explorer land right after the block under the pointer.
      if (dropImages(e, b, api)) { e.preventDefault(); e.stopPropagation(); return; }
      const id = e.dataTransfer.getData('text/block'); if (!id || id === b.id) return;
      e.preventDefault(); native.haptic(1);
      const sibs = api.tree(b.parent_id ?? null).filter((s) => s.id !== id); const next = sibs[sibs.findIndex((s) => s.id === b.id) + 1];
      mutate([upsert('blocks', id, { parent_id: b.parent_id ?? null, ord: keyBetween(b.ord, next?.ord ?? null) })]);
    },
  };

  if (b.type === 'divider') return <div className="blk divider" {...dropProps}>{handle}<hr /></div>;
  if (b.type === 'audio') return <div className="blk" {...dropProps}>{handle}<AudioBlock b={b} api={api} /></div>;
  if (b.type === 'image') return <div className="blk" {...dropProps}>{handle}<ImageBlock b={b} /></div>;

  const cls = b.type === 'heading' ? `h${c.level ?? 1}` : b.type === 'task' ? `task-blk ${task?.status === 'done' ? 'done' : ''}` : b.type;
  const numberIdx = b.type === 'numbered' ? api.tree(b.parent_id ?? null).filter((s, i, arr) => s.type === 'numbered' && arr.slice(arr.indexOf(s), arr.findIndex((x) => x.id === b.id) + 1).every((x) => x.type === 'numbered')).findIndex((s) => s.id === b.id) + 1 : 0;
  return (
    <div className={`blk ${cls}`} {...dropProps}>
      {handle}
      {b.type === 'bullet' && <span className="bullet">•</span>}
      {b.type === 'numbered' && <span className="bullet" style={{ fontSize: 14 }}>{numberIdx}.</span>}
      {b.type === 'task' && task && <Checkbox done={task.status === 'done'} priority={task.priority} onToggle={() => { if (task.status !== 'done') native.haptic(2); toggleTask(task); }} />}
      {b.type === 'toggle' && <button className="icon-btn" style={{ width: 22, height: 26 }} onClick={() => mutate([upsert('blocks', b.id, { content: JSON.stringify({ ...c, collapsed: !c.collapsed }) })])}><ChevronRight size={14} style={{ transform: c.collapsed ? undefined : 'rotate(90deg)', transition: 'transform .12s' }} /></button>}
      {b.type === 'callout' && <span style={{ fontSize: 17, lineHeight: '26px' }}>{c.emoji ?? '💡'}</span>}
      <div ref={ref} className="txt" contentEditable suppressContentEditableWarning data-block={b.id}
        data-ph={b.type === 'heading' ? `Título ${c.level ?? 1}` : b.type === 'task' ? 'Tarefa' : "Digite '/' para comandos"}
        spellCheck={b.type !== 'code'} onInput={onInput} onKeyDown={onKey} onPaste={onPaste} onBlur={() => { if (api.slash?.id === b.id) setTimeout(() => api.setSlash(null), 150); }} />
    </div>
  );
}

function AudioBlock({ b, api }: { b: Block; api: EditorApi }) {
  const att = useData(() => (b.ref_id ? byId<Attachment>('attachments', b.ref_id) : undefined), [b.ref_id]);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (att?.upload_status === 'done') fileUrl(att.id).then(setUrl).catch(() => {}); }, [att?.id, att?.upload_status]);
  if (!att) return <div className="audio-blk"><span className="row"><span className="rec-dot" /> Gravando… use o painel de gravação.</span><button className="btn sm" onClick={() => api.record?.(b.id)}>Abrir gravador</button></div>;
  return (
    <div className="audio-blk">
      <div className="row"><Mic size={14} color="var(--accent)" /><b className="grow ellipsis">{att.filename}</b><span className="faint">{att.duration_ms ? fmtDur(att.duration_ms) : ''}</span></div>
      {url ? <audio controls src={url} /> : <span className="faint">{att.upload_status === 'done' ? 'Carregando…' : 'Enviando…'}</span>}
      {att.transcript ? <div className="transcript">{att.transcript}</div>
        : <span className="faint" style={{ fontSize: 12 }}>{att.transcript_status === 'pending' || att.transcript_status === 'running' ? 'Transcrevendo no Mac…' : att.transcript_status === 'error' ? 'Não foi possível transcrever (confira o modelo whisper em Ajustes).' : ''}</span>}
    </div>
  );
}
export const fmtDur = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function ImageBlock({ b }: { b: Block }) {
  const att = useData(() => (b.ref_id ? byId<Attachment>('attachments', b.ref_id) : undefined), [b.ref_id]);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (att?.upload_status === 'done') fileUrl(att.id).then(setUrl).catch(() => {}); }, [att?.id, att?.upload_status]);
  return <div style={{ flex: 1 }}>{url ? <img src={url} style={{ maxWidth: '100%', borderRadius: 12 }} /> : <div className="faint">Enviando imagem…</div>}</div>;
}

function pickImage(after: Block, api: EditorApi) {
  const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*';
  input.multiple = true;
  input.onchange = () => { const fs = [...(input.files ?? [])]; if (fs.length) void uploadImages(fs, after, api); };
  input.click();
}
/** Handles a drop of image files; returns false when there were none (so block moves etc. go on). */
function dropImages(e: React.DragEvent, after: Block, api: Pick<EditorApi, 'tree'>): boolean {
  const imgs = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
  if (!imgs.length) return false;
  native.haptic(1);
  void uploadImages(imgs, after, api);
  return true;
}

/** Inserts the images in order after `after` (each one after the previous). */
async function uploadImages(files: File[], after: Block, api: Pick<EditorApi, 'tree'>) {
  let prev = after;
  for (const f of files) {
    try { prev = await uploadImage(f, prev, api); } catch (err: any) { ui.toast(`Falha ao enviar ${f.name || 'imagem'}: ${err?.message ?? err}`); }
  }
}

export async function uploadImage(f: File, after: Block, api: Pick<EditorApi, 'tree'>): Promise<Block> {
  const attId = uuidv7(); const blockId = uuidv7();
  // Read the siblings from the live store: the editor's tree is a render-time snapshot and misses blocks just
  // inserted by a previous image of the same drop, which would give keyBetween an inverted pair.
  void api;
  const sibs = rows<Block>('blocks').filter((x) => x.note_id === after.note_id && (x.parent_id ?? null) === (after.parent_id ?? null)).sort(ordCmp);
  const next = sibs.find((x) => ordCmp(x, after) > 0 && x.id !== after.id);
  await mutate([
    upsert('attachments', attId, { owner_type: 'note', owner_id: after.note_id, kind: 'image', filename: f.name || 'imagem.png', mime: f.type, size: f.size, sha256: null, duration_ms: null, transcript: null, transcript_status: null, upload_status: 'pending' }),
    upsert('blocks', blockId, { note_id: after.note_id, parent_id: after.parent_id ?? null, ord: keyBetween(after.ord, next?.ord ?? null), type: 'image', content: '{}', ref_type: 'attachment', ref_id: attId }),
  ]);
  await uploadFile(attId, f);
  return byId<Block>('blocks', blockId) ?? after;
}

/** Appends an audio attachment block to a note (used by the recorder). */
export async function appendAudioBlock(noteId: string, attId: string, blockId?: string) {
  const existing = blockId ? byId<Block>('blocks', blockId) : undefined;
  if (existing) return mutate([upsert('blocks', existing.id, { ref_type: 'attachment', ref_id: attId })]);
  const last = rows<Block>('blocks').filter((b) => b.note_id === noteId && !b.parent_id).sort(ordCmp).at(-1);
  return mutate([upsert('blocks', uuidv7(), { note_id: noteId, parent_id: null, ord: keyBetween(last?.ord ?? null, null), type: 'audio', content: '{}', ref_type: 'attachment', ref_id: attId })]);
}
