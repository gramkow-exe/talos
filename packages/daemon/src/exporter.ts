import { mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store.ts';
import type { Flow, Integration, Skill } from './types.ts';
import { getIntegrationType } from './integrations/index.ts';

export interface Bundle {
  talos: 1;
  exportedAt: string;
  flows: Flow[];
  skills: Skill[];
  integrations: Pick<Integration, 'id' | 'type' | 'name' | 'config'>[];
}

const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'item';

export function exportBundle(store: Store, flowIds?: string[]): Bundle {
  const flows = store.listFlows().filter((f) => !flowIds || flowIds.includes(f.id));
  // Only skills/integrations actually referenced when exporting a subset.
  const refs = new Set<string>();
  for (const f of flows) for (const n of f.nodes) for (const v of Object.values(n.config ?? {})) if (typeof v === 'string') refs.add(v);
  const skills = store.listSkills().filter((s) => !flowIds || refs.has(s.id));
  const integrations = store.listIntegrations().filter((i) => !flowIds || refs.has(i.id))
    .map(({ id, type, name, config }) => ({ id, type, name, config }));
  return { talos: 1, exportedAt: new Date().toISOString(), flows, skills, integrations };
}

export function importBundle(store: Store, b: Partial<Bundle>) {
  const counts = { flows: 0, skills: 0, integrations: 0 };
  for (const i of b.integrations ?? []) {
    const existing = store.getIntegration(i.id);
    const def = getIntegrationType(i.type);
    const needsSecret = def?.fields.some((f) => f.secret && f.required) ?? false;
    store.saveIntegration({
      id: i.id, type: i.type, name: i.name, config: i.config ?? {},
      secrets: existing?.secrets ?? [],
      status: existing?.status ?? (needsSecret ? 'missing_secret' : 'unknown'),
    });
    counts.integrations++;
  }
  for (const s of b.skills ?? []) { store.saveSkill(s); counts.skills++; }
  for (const f of b.flows ?? []) { store.saveFlow(f); counts.flows++; }
  return counts;
}

interface PromptRow { id: string; name: string; description: string; body: string }
/** v2 stores keep a reusable prompt library in the synced `prompts` table. */
const repoOf = (store: Store): any => (store as any).repo ?? null;
function listPrompts(store: Store): PromptRow[] {
  const repo = repoOf(store);
  if (!repo) return [];
  return (repo.db.prepare('SELECT id, name, description, body FROM prompts WHERE deleted_at IS NULL ORDER BY name').all() as any[])
    .map((r) => ({ id: r.id, name: r.name, description: r.description ?? '', body: r.body }));
}

/** Write one JSON file per item: workspace/{agents,flows,prompts,skills,integrations}/<slug>.json */
export function exportToDir(store: Store, dir: string) {
  const b = exportBundle(store);
  const agents = b.flows.filter((f) => f.kind === 'bot');
  const flows = b.flows.filter((f) => f.kind !== 'bot');
  const prompts = listPrompts(store);
  const sections: [string, { id: string; name: string }[]][] = [['agents', agents], ['flows', flows], ['prompts', prompts], ['skills', b.skills], ['integrations', b.integrations]];
  for (const [name, items] of sections) {
    const sub = join(dir, name);
    mkdirSync(sub, { recursive: true });
    for (const f of readdirSync(sub)) if (f.endsWith('.json')) rmSync(join(sub, f));
    const used = new Set<string>();
    for (const item of items) {
      let s = slug(item.name);
      while (used.has(s)) s += '-' + item.id.slice(-4);
      used.add(s);
      writeFileSync(join(sub, `${s}.json`), JSON.stringify(item, null, 2) + '\n');
    }
  }
  return { agents: agents.length, flows: flows.length, prompts: prompts.length, skills: b.skills.length, integrations: b.integrations.length };
}

export function readDir(dir: string): Partial<Bundle> & { prompts?: PromptRow[] } {
  const read = (name: string) => {
    const sub = join(dir, name);
    if (!existsSync(sub)) return [];
    return readdirSync(sub).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(sub, f), 'utf8')));
  };
  // Agents are flows with kind 'bot'; StoreV2.saveFlow routes them to the `agents` table.
  return { flows: [...read('agents').map((a) => ({ ...a, kind: 'bot' })), ...read('flows')], prompts: read('prompts'), skills: read('skills'), integrations: read('integrations') };
}

export function importFromDir(store: Store, dir: string) {
  const b = readDir(dir);
  const counts = { ...importBundle(store, b), prompts: 0 };
  const repo = repoOf(store);
  if (repo) for (const p of b.prompts ?? []) {
    if (!p?.id || !p.name || typeof p.body !== 'string') continue;
    repo.upsert('prompts', p.id, { name: p.name, description: p.description ?? '', body: p.body });
    counts.prompts++;
  }
  return counts;
}
