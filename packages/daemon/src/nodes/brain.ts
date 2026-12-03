import type { NodeDef } from './types.ts';
import { COMMON_FIELDS } from './types.ts';
import type { BrainStore } from '../brain/store.ts';

const ddmm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

/** "ontem" / "hoje" / "anteontem" → dd/mm; anything else is used as typed. */
export function resolveSectionName(s: string, now = new Date()): string {
  const t = s.trim().toLowerCase();
  const back = t === 'hoje' ? 0 : t === 'ontem' ? 1 : t === 'anteontem' ? 2 : -1;
  if (back < 0) return s.trim();
  const d = new Date(now); d.setDate(d.getDate() - back);
  return ddmm(d);
}

const DATE_MARK = /^[\s>#*\-_]*\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/;
const headingLevel = (l: string) => /^(#{1,6})\s/.exec(l)?.[1].length ?? 0;
const strip = (l: string) => l.replace(/^[\s>#*\-_]+/, '').replace(/[*_]+/g, '').trim();

/**
 * Extracts the block that starts at a line beginning with `name` (heading, bold, bullet or plain,
 * e.g. "## 01/12", "**01/12**", "01/12 - segunda") and ends at the next heading of the same or higher
 * level or, for a non-heading marker, at the next date marker / heading. Dates match without leading
 * zeros too ("1/12" = "01/12"). Returns null when the section is not found.
 */
export function extractSection(body: string, name: string): string | null {
  const lines = body.split('\n');
  const norm = (s: string) => s.toLowerCase().replace(/\b0(\d)/g, '$1');
  const want = norm(name);
  const start = lines.findIndex((l) => {
    const s = norm(strip(l));
    return s === want || (s.startsWith(want) && !/[\w/]/.test(s.charAt(want.length)));
  });
  if (start < 0) return null;
  const level = headingLevel(lines[start]);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const h = headingLevel(lines[i]);
    if (level ? h > 0 && h <= level : h > 0 || DATE_MARK.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start + 1, end).join('\n').trim();
}

/** Reads a note (optionally one section) by title. `null` text = note/section not found. */
export function readNote(brain: BrainStore, title: string, sectionRaw = ''): { text: string | null; title: string; section: string; id?: string; why?: string } {
  const note = brain.findNoteByTitle(title.trim());
  const section = sectionRaw.trim() ? resolveSectionName(sectionRaw) : '';
  if (!note) return { text: null, title, section, why: `Nota "${title}" não encontrada` };
  if (!section) return { text: note.body, title: note.title, section, id: note.id };
  const text = extractSection(note.body, section);
  return { text, title: note.title, section, id: note.id, why: text === null ? `Seção "${section}" não encontrada em "${note.title}"` : undefined };
}

/**
 * "Notas de contexto" of the AI nodes: one note per line, "Título" or "Título > seção" (seção: ontem, hoje, 01/12…).
 * Returns the block appended to the prompt ('' when nothing was found).
 */
export function noteContext(brain: BrainStore | undefined, spec: unknown, log: (s: string) => void): string {
  const lines = String(spec ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  if (!brain) { log('Segundo cérebro indisponível — notas de contexto ignoradas'); return ''; }
  const blocks: string[] = [];
  for (const line of lines) {
    const [title, section = ''] = line.split('>').map((x) => x.trim());
    const r = readNote(brain, title, section);
    if (r.text === null || !r.text.trim()) { log(`${r.why ?? `"${line}" está vazia`} — ignorada`); continue; }
    const label = r.section ? `${r.title} — ${r.section}` : r.title;
    log(`Contexto: nota "${label}" (${r.text.split('\n').length} linha(s))`);
    blocks.push(`<nota titulo="${label.replace(/"/g, "'")}">\n${r.text.trim()}\n</nota>`);
  }
  return blocks.length ? `Anotações do usuário no segundo cérebro (use como contexto):\n\n${blocks.join('\n\n')}` : '';
}

export const brainNodes: NodeDef[] = [
  {
    type: 'brain.note', category: 'system', label: 'Ler nota', icon: 'note.text',
    description: 'Lê uma nota do segundo cérebro (inteira ou só uma seção, ex.: o dia de ontem) para usar nos próximos passos.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'title', label: 'Título da nota', type: 'string', required: true, placeholder: 'daily' },
      { key: 'section', label: 'Seção (opcional)', type: 'string', placeholder: 'ontem, hoje ou 01/12',
        help: 'Pega só o trecho abaixo da linha que começa com esse texto. "ontem"/"hoje" viram dd/mm.' },
      { key: 'missing', label: 'Se não encontrar', type: 'select', default: 'empty', options: [
        { value: 'empty', label: 'Seguir com texto vazio' }, { value: 'fail', label: 'Falhar o passo' }] },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const brain = ctx.services.brain;
      if (!brain) throw new Error('Segundo cérebro indisponível');
      const r = readNote(brain, String(ctx.config.title ?? ''), String(ctx.config.section ?? ''));
      if (r.text === null) {
        if (ctx.config.missing === 'fail') throw new Error(r.why);
        ctx.log(r.why + ' — seguindo com texto vazio');
        return { output: { text: '', found: false, title: r.title, section: r.section } };
      }
      return { output: { text: r.text, found: true, id: r.id, title: r.title, section: r.section || null } };
    },
  },
];
