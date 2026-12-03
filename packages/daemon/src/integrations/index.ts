import type { Store } from '../store.ts';
import { now } from '../store.ts';
import type { FieldDef, Integration } from '../types.ts';
import { getSecret, setSecret, deleteSecret } from '../keychain.ts';
import { runProc, which } from '../proc.ts';

export interface IntegrationTypeDef {
  type: string;
  label: string;
  description: string;
  icon: string;
  kind: 'agent' | 'api' | 'cli';
  fields: FieldDef[];
  test?: (cfg: Record<string, any>, secrets: Record<string, string>) => Promise<{ ok: boolean; info: string }>;
}

async function cliVersion(bin: string, expect?: RegExp, reject?: { re: RegExp; msg: string }) {
  const path = await which(bin);
  if (!path) return { ok: false, info: `"${bin}" não encontrado no PATH` };
  try {
    const r = await runProc(path, ['--version'], { timeoutMs: 20000 });
    const out = (r.stdout + r.stderr).trim().split('\n')[0];
    if (reject && reject.re.test(out)) return { ok: false, info: `${reject.msg} (${path} → ${out})` };
    if (expect && !expect.test(out)) return { ok: false, info: `Versão inesperada: ${out}` };
    return { ok: r.code === 0, info: `${out} — ${path}` };
  } catch (e: any) {
    return { ok: false, info: e.message };
  }
}

async function httpCheck(url: string, init: RequestInit, okFn: (body: any, res: Response) => string | null) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    let body: any = text; try { body = JSON.parse(text); } catch { /* text */ }
    if (!res.ok) return { ok: false, info: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    const info = okFn(body, res);
    return info === null ? { ok: false, info: JSON.stringify(body).slice(0, 200) } : { ok: true, info };
  } catch (e: any) { return { ok: false, info: e.message }; }
}

const PERMISSION_MODES = [
  { value: 'default', label: 'Padrão (nega ferramentas que pedem permissão)' },
  { value: 'acceptEdits', label: 'Aceitar edições de arquivo' },
  { value: 'plan', label: 'Somente planejar (leitura)' },
  { value: 'bypassPermissions', label: 'Sem restrições (cuidado)' },
];

export const INTEGRATION_TYPES: IntegrationTypeDef[] = [
  {
    type: 'claude_code', label: 'Claude Code', kind: 'agent', icon: 'sparkles',
    description: 'Executa prompts com o CLI `claude -p` (usa seu login do Claude Code).',
    fields: [
      { key: 'binary', label: 'Executável', type: 'path', default: 'claude' },
      { key: 'model', label: 'Modelo padrão', type: 'string', placeholder: 'ex.: sonnet, opus' },
      { key: 'permissionMode', label: 'Permissões padrão', type: 'select', default: 'acceptEdits', options: PERMISSION_MODES },
      { key: 'cwd', label: 'Pasta de trabalho padrão', type: 'path', placeholder: '~' },
    ],
    test: async (c) => {
      const v = await cliVersion(c.binary || 'claude', /claude/i);
      if (!v.ok) return v;
      // --version works even logged out: check the session for real.
      try {
        const bin = (await which(c.binary || 'claude')) ?? 'claude';
        const r = await runProc(bin, ['auth', 'status'], { timeoutMs: 20000 });
        const st = JSON.parse(r.stdout || '{}');
        if (st.loggedIn === false) return { ok: false, info: 'Não está logado. Abra o Terminal e rode: claude auth login' };
        return { ok: true, info: `${v.info}${st.email ? ` — ${st.email}` : ''}` };
      } catch { return v; }
    },
  },
  {
    type: 'cursor_agent', label: 'Cursor Agent', kind: 'agent', icon: 'cursorarrow.rays',
    description: 'Executa prompts com o CLI `cursor-agent -p`. API key opcional (CURSOR_API_KEY).',
    fields: [
      { key: 'binary', label: 'Executável', type: 'path', default: 'cursor-agent' },
      { key: 'model', label: 'Modelo padrão', type: 'string', placeholder: 'ex.: auto, gpt-5, sonnet-4' },
      { key: 'cwd', label: 'Pasta de trabalho padrão', type: 'path' },
      { key: 'apiKey', label: 'API key (opcional)', type: 'secret', secret: true },
    ],
    test: (c) => cliVersion(c.binary || 'cursor-agent', undefined, {
      re: /grok/i, msg: 'Este "cursor-agent" é na verdade o Grok (atalho instalado pelo Grok Build). Instale o Cursor CLI (curl https://cursor.com/install -fsS | bash) ou aponte o executável correto',
    }).then(async (v) => {
      if (!v.ok) return v;
      try {
        const bin = (await which(c.binary || 'cursor-agent')) ?? 'cursor-agent';
        const r = await runProc(bin, ['status'], { timeoutMs: 20000 });
        const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '');
        if (/not logged in|login required/i.test(out)) return { ok: false, info: 'Não está logado. Abra o Terminal e rode: cursor-agent login' };
        const who = out.match(/Logged in as\s+(\S+)/i)?.[1];
        return { ok: true, info: who ? `${v.info} — ${who}` : v.info };
      } catch { return v; }
    }),
  },
  {
    type: 'grok', label: 'Grok Build', kind: 'agent', icon: 'bolt.horizontal',
    description: 'Executa prompts com o CLI `grok -p` da xAI.',
    fields: [
      { key: 'binary', label: 'Executável', type: 'path', default: 'grok' },
      { key: 'model', label: 'Modelo padrão', type: 'string' },
      { key: 'permissionMode', label: 'Permissões padrão', type: 'select', default: 'acceptEdits', options: PERMISSION_MODES },
      { key: 'cwd', label: 'Pasta de trabalho padrão', type: 'path' },
    ],
    test: (c) => cliVersion(c.binary || 'grok', /grok/i),
  },
  {
    type: 'http', label: 'API HTTP', kind: 'api', icon: 'network',
    description: 'Base URL + autenticação reutilizável nos nós HTTP.',
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'string', required: true, placeholder: 'https://api.exemplo.com' },
      { key: 'authType', label: 'Autenticação', type: 'select', default: 'none', options: [
        { value: 'none', label: 'Nenhuma' }, { value: 'bearer', label: 'Bearer token' },
        { value: 'basic', label: 'Basic (usuário/senha)' }, { value: 'header', label: 'Header customizado' }] },
      { key: 'headerName', label: 'Nome do header', type: 'string', placeholder: 'X-API-Key' },
      { key: 'username', label: 'Usuário', type: 'string' },
      { key: 'token', label: 'Token / senha', type: 'secret', secret: true },
    ],
    test: (c, s) => httpCheck(c.baseUrl, { headers: authHeaders(c, s) }, (_b, res) => `HTTP ${res.status}`),
  },
  {
    type: 'github', label: 'GitHub', kind: 'api', icon: 'chevron.left.forwardslash.chevron.right',
    description: 'Token pessoal (fine-grained) para gatilhos e chamadas à API do GitHub.',
    fields: [
      { key: 'apiUrl', label: 'API URL', type: 'string', default: 'https://api.github.com' },
      { key: 'token', label: 'Token', type: 'secret', secret: true, required: true },
    ],
    test: (c, s) => httpCheck(`${c.apiUrl || 'https://api.github.com'}/user`, { headers: githubHeaders(s.token) }, (b) => b?.login ? `Conectado como ${b.login}` : null),
  },
  {
    type: 'slack', label: 'Slack', kind: 'api', icon: 'number',
    description: 'Bot token (xoxb-…) para ler canais e enviar mensagens.',
    fields: [{ key: 'botToken', label: 'Bot token', type: 'secret', secret: true, required: true }],
    test: (_c, s) => httpCheck('https://slack.com/api/auth.test', { method: 'POST', headers: { Authorization: `Bearer ${s.botToken}` } },
      (b) => b?.ok ? `Conectado: ${b.team} / ${b.user}` : null),
  },
  {
    type: 'linear', label: 'Linear', kind: 'api', icon: 'line.3.horizontal.decrease.circle',
    description: 'API key pessoal do Linear.',
    fields: [{ key: 'apiKey', label: 'API key', type: 'secret', secret: true, required: true }],
    test: (_c, s) => httpCheck('https://api.linear.app/graphql', {
      method: 'POST', headers: { Authorization: s.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ viewer { name email } }' }),
    }, (b) => b?.data?.viewer ? `Conectado como ${b.data.viewer.name}` : null),
  },
];

export const getIntegrationType = (t: string) => INTEGRATION_TYPES.find((d) => d.type === t);

export function githubHeaders(token?: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'talos-local',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export function authHeaders(cfg: Record<string, any>, secrets: Record<string, string>): Record<string, string> {
  switch (cfg.authType) {
    case 'bearer': return { Authorization: `Bearer ${secrets.token ?? ''}` };
    case 'basic': return { Authorization: `Basic ${Buffer.from(`${cfg.username ?? ''}:${secrets.token ?? ''}`).toString('base64')}` };
    case 'header': return { [cfg.headerName || 'X-API-Key']: secrets.token ?? '' };
    default: return {};
  }
}

const account = (id: string, key: string) => `${id}:${key}`;

export async function readSecrets(it: Integration): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const key of it.secrets) {
    const v = await getSecret(account(it.id, key));
    if (v !== null) out[key] = v;
  }
  return out;
}

export async function writeSecret(store: Store, it: Integration, key: string, value: string) {
  if (value) {
    await setSecret(account(it.id, key), value);
    if (!it.secrets.includes(key)) it.secrets.push(key);
  } else {
    await deleteSecret(account(it.id, key));
    it.secrets = it.secrets.filter((k) => k !== key);
  }
  return store.saveIntegration(it);
}

export async function removeIntegration(store: Store, id: string) {
  const it = store.getIntegration(id);
  if (!it) return;
  for (const key of it.secrets) await deleteSecret(account(id, key));
  store.deleteIntegration(id);
}

export async function testIntegration(store: Store, id: string): Promise<Integration> {
  const it = store.getIntegration(id);
  if (!it) throw new Error('Integração não encontrada');
  const def = getIntegrationType(it.type);
  const secrets = await readSecrets(it);
  const missing = def?.fields.filter((f) => f.secret && f.required && !secrets[f.key]).map((f) => f.label) ?? [];
  let result: { ok: boolean; info: string };
  if (missing.length) result = { ok: false, info: `Falta: ${missing.join(', ')}` };
  else result = def?.test ? await def.test(it.config, secrets) : { ok: true, info: 'Sem teste disponível' };
  return store.saveIntegration({ ...it, status: missing.length ? 'missing_secret' : result.ok ? 'ok' : 'error', info: result.info, checkedAt: now() });
}

/** Load an integration (by id, or the first one of the expected types) with its secrets. */
export async function loadIntegration(store: Store, id: string | undefined, types?: string[]) {
  let it = id ? store.getIntegration(id) : null;
  if (!it && types?.length) it = store.listIntegrations().find((i) => types.includes(i.type)) ?? null;
  if (!it) throw new Error(`Integração não configurada${types ? ` (${types.join('/')})` : ''}. Cadastre em Integrações.`);
  if (types && !types.includes(it.type)) throw new Error(`Integração "${it.name}" é do tipo ${it.type}, esperado ${types.join('/')}`);
  return { integration: it, secrets: await readSecrets(it) };
}

/** Auto-create integrations for agent CLIs found on this Mac. */
export async function detectIntegrations(store: Store): Promise<Integration[]> {
  const existing = store.listIntegrations();
  const created: Integration[] = [];
  const candidates: [string, string, string][] = [['claude_code', 'claude', 'Claude Code'], ['cursor_agent', 'cursor-agent', 'Cursor Agent'], ['grok', 'grok', 'Grok Build']];
  for (const [type, bin, name] of candidates) {
    if (existing.some((i) => i.type === type)) continue;
    if (!(await which(bin))) continue;
    const it = store.saveIntegration({ type, name, config: { binary: bin } });
    created.push(await testIntegration(store, it.id));
  }
  return created;
}
