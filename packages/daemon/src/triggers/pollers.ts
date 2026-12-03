import { createHash } from 'node:crypto';
import { getPath } from '../template.ts';
import { authHeaders, githubHeaders, loadIntegration } from '../integrations/index.ts';
import { joinUrl } from '../nodes/http.ts';
import type { Store } from '../store.ts';
import type { Config } from '../types.ts';

export interface PollItem { key: string; payload: any }
export interface PollResult { items: PollItem[]; state?: any } // items newest-first or any order

async function getJson(url: string, headers: Record<string, string>, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers as any) }, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function github(store: Store, c: Config, state: any): Promise<PollResult> {
  const { integration, secrets } = await loadIntegration(store, c.integration, ['github']);
  const api = integration.config.apiUrl || 'https://api.github.com';
  const h = githubHeaders(secrets.token);
  const repo = String(c.repo).trim();
  const r = (path: string) => getJson(`${api}${path}`, h);
  switch (c.event) {
    case 'pr_opened': return { items: (await r(`/repos/${repo}/pulls?state=open&sort=created&direction=desc&per_page=30`)).map((p: any) => ({ key: String(p.id), payload: p })) };
    case 'pr_merged': return { items: (await r(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30`)).filter((p: any) => p.merged_at).map((p: any) => ({ key: String(p.id), payload: p })) };
    case 'pr_review_requested': {
      const q = encodeURIComponent(`is:pr is:open review-requested:@me repo:${repo}`);
      return { items: (await r(`/search/issues?q=${q}&per_page=30`)).items.map((p: any) => ({ key: String(p.id), payload: p })) };
    }
    case 'push': {
      const branch = c.branch ? `&sha=${encodeURIComponent(c.branch)}` : '';
      return { items: (await r(`/repos/${repo}/commits?per_page=20${branch}`)).map((cm: any) => ({ key: cm.sha, payload: cm })) };
    }
    case 'issue_opened': return { items: (await r(`/repos/${repo}/issues?state=open&sort=created&direction=desc&per_page=30`)).filter((i: any) => !i.pull_request).map((i: any) => ({ key: String(i.id), payload: i })) };
    case 'issue_labeled': return { items: (await r(`/repos/${repo}/issues?state=open&labels=${encodeURIComponent(c.label ?? '')}&per_page=30`)).map((i: any) => ({ key: String(i.id), payload: i })) };
    case 'workflow_completed': {
      const branch = c.branch ? `&branch=${encodeURIComponent(c.branch)}` : '';
      return { items: (await r(`/repos/${repo}/actions/runs?status=completed&per_page=20${branch}`)).workflow_runs.map((w: any) => ({ key: String(w.id), payload: w })) };
    }
    case 'release': return { items: (await r(`/repos/${repo}/releases?per_page=10`)).map((x: any) => ({ key: String(x.id), payload: x })) };
    default: throw new Error(`Evento GitHub desconhecido: ${c.event}`);
  }
}

async function slack(store: Store, c: Config): Promise<PollResult> {
  const { secrets } = await loadIntegration(store, c.integration, ['slack']);
  const body = await getJson(`https://slack.com/api/conversations.history?channel=${encodeURIComponent(c.channel)}&limit=30`, { Authorization: `Bearer ${secrets.botToken}` });
  if (!body.ok) throw new Error(`Slack: ${body.error}`);
  const needle = String(c.contains ?? '').toLowerCase();
  return {
    items: body.messages
      .filter((m: any) => !m.subtype && (!needle || String(m.text ?? '').toLowerCase().includes(needle)))
      .map((m: any) => ({ key: m.ts, payload: { ...m, channel: c.channel } })),
  };
}

async function linear(store: Store, c: Config, state: any): Promise<PollResult> {
  const { secrets } = await loadIntegration(store, c.integration, ['linear']);
  const filter = c.team ? `, filter: { team: { key: { eq: "${String(c.team).replace(/"/g, '')}" } } }` : '';
  const order = c.event === 'status_changed' ? 'updatedAt' : 'createdAt';
  const query = `{ issues(first: 30, orderBy: ${order}${filter}) { nodes { id identifier title description url priority createdAt updatedAt state { name type } assignee { name } team { key } } } }`;
  const body = await getJson('https://api.linear.app/graphql', { Authorization: secrets.apiKey, 'Content-Type': 'application/json' }, { method: 'POST', body: JSON.stringify({ query }) });
  if (body.errors) throw new Error(`Linear: ${body.errors[0]?.message}`);
  const issues = body.data.issues.nodes as any[];
  if (c.event !== 'status_changed') return { items: issues.map((i) => ({ key: i.id, payload: i })) };
  // status changes: compare against the last known state per issue
  const known: Record<string, string> = state.states ?? {};
  const items: PollItem[] = [];
  for (const i of issues) {
    const prev = known[i.id];
    if (prev && prev !== i.state.name) items.push({ key: `${i.id}:${i.updatedAt}`, payload: { ...i, previousState: prev } });
    known[i.id] = i.state.name;
  }
  return { items, state: { states: known } };
}

async function generic(store: Store, c: Config): Promise<PollResult> {
  let headers: Record<string, string> = {};
  let base = '';
  if (c.integration) {
    const { integration: it, secrets } = await loadIntegration(store, c.integration);
    if (it.type === 'http') { headers = authHeaders(it.config, secrets); base = it.config.baseUrl ?? ''; }
    if (it.type === 'github') { headers = githubHeaders(secrets.token); base = it.config.apiUrl || 'https://api.github.com'; }
    if (it.type === 'slack') headers = { Authorization: `Bearer ${secrets.botToken}` };
    if (it.type === 'linear') headers = { Authorization: secrets.apiKey };
  }
  const url = joinUrl(base, String(c.url));
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  let body: any = text; try { body = JSON.parse(text); } catch { /* text */ }
  if (c.mode === 'changed') {
    const hash = createHash('sha256').update(text).digest('hex');
    return { items: [{ key: hash, payload: body }] };
  }
  const list = c.itemsPath ? getPath(body, c.itemsPath) : body;
  if (!Array.isArray(list)) throw new Error(`"${c.itemsPath || 'resposta'}" não é uma lista`);
  const idField = c.idField || 'id';
  return { items: list.map((it: any) => ({ key: String(getPath(it, idField) ?? JSON.stringify(it)), payload: it })) };
}

export const POLLERS: Record<string, (store: Store, c: Config, state: any) => Promise<PollResult>> = {
  'trigger.github': github,
  'trigger.slack': slack,
  'trigger.linear': linear,
  'trigger.poll': generic,
};
