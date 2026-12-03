// Exports the second brain as an Obsidian-compatible vault folder (Markdown + frontmatter + attachments).
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

type Api = (method: string, path: string) => Promise<any>;

const safe = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Sem título';

export async function exportVault(api: Api, dir: string): Promise<{ notes: number; attachments: number; dir: string }> {
  mkdirSync(dir, { recursive: true });
  const list: any[] = await api('GET', '/notes');
  const used = new Set<string>();
  let notes = 0, files = 0;
  for (const s of list) {
    const n = await api('GET', `/notes/${s.id}`);
    const folder = n.folder ? join(dir, ...n.folder.split('/').map(safe)) : dir;
    mkdirSync(folder, { recursive: true });
    let base = safe(n.title);
    for (let i = 2; used.has(join(folder, base).toLowerCase()); i++) base = `${safe(n.title)} ${i}`;
    used.add(join(folder, base).toLowerCase());

    const atts: any[] = await api('GET', `/notes/${n.id}/attachments`);
    const attDir = join(dir, 'attachments');
    const rel: Record<string, string> = {};
    for (const a of atts) {
      if (!existsSync(a.path)) continue;
      mkdirSync(attDir, { recursive: true });
      const name = `${n.id.slice(-6)}-${a.filename}`;
      copyFileSync(a.path, join(attDir, name));
      rel[a.id] = name;
      files++;
    }
    if (n.kind === 'drawing') {
      writeFileSync(join(folder, `${base}.excalidraw`), n.body || '{}');
    } else {
      const body = String(n.body)
        .replace(/!\[([^\]]*)\]\(attachment:([^)\s]+)\)/g, (m, _alt, id) => (rel[id] ? `![[${rel[id]}]]` : m))
        .replace(/\[([^\]]+)\]\(attachment:([^)\s]+)\)/g, (m, _t, id) => (rel[id] ? `[[${rel[id]}]]` : m));
      const fm = ['---', `id: ${n.id}`, `created: ${n.createdAt}`, `updated: ${n.updatedAt}`];
      if (n.tags?.length) fm.push('tags:', ...n.tags.map((t: string) => `  - ${t}`));
      if (n.pinned) fm.push('pinned: true');
      fm.push('---', '');
      writeFileSync(join(folder, `${base}.md`), fm.join('\n') + body);
    }
    notes++;
  }
  return { notes, attachments: files, dir };
}
