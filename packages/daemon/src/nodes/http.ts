import type { NodeDef } from './types.ts';
import { COMMON_FIELDS } from './types.ts';
import { authHeaders, githubHeaders } from '../integrations/index.ts';

/** Resolve base URL + auth headers for any API integration type. */
export async function apiAuth(ctx: { services: any }, integrationId?: string): Promise<{ base: string; headers: Record<string, string> }> {
  if (!integrationId) return { base: '', headers: {} };
  const { integration: it, secrets } = await ctx.services.integration(integrationId);
  switch (it.type) {
    case 'github': return { base: it.config.apiUrl || 'https://api.github.com', headers: githubHeaders(secrets.token) };
    case 'slack': return { base: 'https://slack.com/api', headers: { Authorization: `Bearer ${secrets.botToken ?? ''}` } };
    case 'linear': return { base: 'https://api.linear.app', headers: { Authorization: secrets.apiKey ?? '' } };
    case 'http': return { base: it.config.baseUrl ?? '', headers: authHeaders(it.config, secrets) };
    default: throw new Error(`Integração ${it.name} não é uma API HTTP`);
  }
}

export function joinUrl(base: string, url: string) {
  if (!base || /^https?:\/\//i.test(url)) return url;
  return base.replace(/\/+$/, '') + '/' + url.replace(/^\/+/, '');
}

function toObject(v: any): Record<string, string> {
  if (!v) return {};
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return {}; } }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]));
}

export const httpNodes: NodeDef[] = [
  {
    type: 'http.request', category: 'http', label: 'Requisição HTTP', icon: 'network',
    description: 'Chama uma rota/API (GET, POST…). Usa a auth de uma integração.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'integration', label: 'Integração (opcional)', type: 'integration', integrationTypes: ['http', 'github', 'slack', 'linear'] },
      { key: 'method', label: 'Método', type: 'select', default: 'GET', options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => ({ value: m, label: m })) },
      { key: 'url', label: 'URL ou caminho', type: 'string', required: true, placeholder: 'https://… ou /v1/itens' },
      { key: 'query', label: 'Query (JSON)', type: 'keyvalue' },
      { key: 'headers', label: 'Headers (JSON)', type: 'keyvalue' },
      { key: 'body', label: 'Body', type: 'json', help: 'Objeto JSON ou texto. Aceita {{templates}}' },
      { key: 'failOnHttpError', label: 'Falhar em status >= 400', type: 'boolean', default: true },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const c = ctx.config;
      const { base, headers: authH } = await apiAuth(ctx, c.integration);
      const url = new URL(joinUrl(base, String(c.url)));
      for (const [k, v] of Object.entries(toObject(c.query))) url.searchParams.set(k, v);
      const headers: Record<string, string> = { ...authH, ...toObject(c.headers) };
      let body: any;
      const method = String(c.method || 'GET').toUpperCase();
      if (c.body !== undefined && c.body !== '' && c.body !== null && !['GET', 'HEAD'].includes(method)) {
        if (typeof c.body === 'string') {
          body = c.body;
        } else {
          body = JSON.stringify(c.body);
          headers['Content-Type'] ??= 'application/json';
        }
      }
      ctx.log(`${method} ${url.toString()}`);
      const res = await fetch(url, { method, headers, body, signal: ctx.signal });
      const text = await res.text();
      let parsed: any = text;
      if ((res.headers.get('content-type') ?? '').includes('json') || /^[\[{]/.test(text.trim())) {
        try { parsed = JSON.parse(text); } catch { /* keep text */ }
      }
      ctx.log(`→ ${res.status} (${text.length} bytes)`);
      if (c.failOnHttpError !== false && res.status >= 400) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
      return { output: { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers), body: parsed } };
    },
  },
];
