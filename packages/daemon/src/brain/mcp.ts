#!/usr/bin/env node
// MCP server (stdio, JSON-RPC 2.0, newline-delimited) exposing the Talos second brain to agent CLIs.
// It talks to the running daemon over the local API, so every change goes through one writer and
// the app updates live. Started by agents.ts with `--mcp-config` (server name: talos_brain).
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { TOKEN_PATH, PORT } from '../paths.ts';

const BASE = `http://127.0.0.1:${PORT}`;

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const token = readFileSync(TOKEN_PATH, 'utf8').trim();
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

async function resolveNote(a: { id?: string; title?: string }): Promise<any> {
  if (a.id) return api('GET', `/notes/${encodeURIComponent(a.id)}`);
  const t = (a.title ?? '').trim();
  if (!t) return api('GET', '/notes/inbox');
  // An existing note with that exact title wins over the shortcuts (a note literally called "daily").
  const list = await api('GET', '/notes');
  const hit = list.find((n: any) => n.title.toLowerCase() === t.toLowerCase());
  if (hit) return api('GET', `/notes/${hit.id}`);
  if (/^inbox$/i.test(t)) return api('GET', '/notes/inbox');
  if (/^(hoje|di[aá]rio|daily|today)$/i.test(t)) return api('GET', '/notes/daily');
  throw new Error(`Nota "${t}" não encontrada`);
}

const fmtTask = (t: any) =>
  `${'  '.repeat(t.depth)}- [${t.done ? 'x' : ' '}] ${t.text} (id ${t.id}; nota "${t.noteTitle}")` +
  (t.due ? ` 📅 ${t.due}` : '') + (t.remindAt ? ` ⏰ ${new Date(t.remindAt).toLocaleString('pt-BR')}` : '');

const WHEN = 'Data/hora: ISO, "YYYY-MM-DD HH:mm" ou português natural ("amanhã 9h", "sex 17:00", "daqui 30 min", "25/12 8h").';

const TOOLS: { name: string; description: string; inputSchema: any; run: (a: any) => Promise<string> }[] = [
  {
    name: 'search_notes',
    description: 'Busca de texto completo nas notas do usuário (ignora acentos). Retorna títulos, ids e trechos.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: async ({ query }) => {
      const r = await api('GET', `/notes?q=${encodeURIComponent(query)}`);
      if (!r.length) return 'Nenhuma nota encontrada.';
      return r.map((n: any) => `• ${n.title} (id ${n.id}${n.folder ? `, pasta ${n.folder}` : ''})\n  ${(n.snippet || n.preview).replace(/[«»]/g, '**')}`).join('\n');
    },
  },
  {
    name: 'list_notes',
    description: 'Lista as notas mais recentes (título, id, pasta, prévia).',
    inputSchema: { type: 'object', properties: { folder: { type: 'string' }, limit: { type: 'number' } } },
    run: async ({ folder, limit }) => {
      const r = await api('GET', '/notes' + (folder ? `?folder=${encodeURIComponent(folder)}` : ''));
      return r.slice(0, limit ?? 30).map((n: any) => `• ${n.title} (id ${n.id}${n.folder ? `, ${n.folder}` : ''}) — ${n.preview}`).join('\n') || 'Nenhuma nota.';
    },
  },
  {
    name: 'read_note',
    description: 'Lê o conteúdo Markdown completo de uma nota, por id ou título ("Inbox" e "hoje" são atalhos).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' } } },
    run: async (a) => { const n = await resolveNote(a); return `# ${n.title} (id ${n.id})\n\n${n.kind === 'drawing' ? '[desenho]' : n.body}`; },
  },
  {
    name: 'create_note',
    description: 'Cria uma nota em Markdown. Use "- [ ] tarefa" para checklists (indentação cria sub-itens), "(@amanhã 9h)" numa tarefa para lembrete, [[Outra nota]] para links e #tags.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' }, folder: { type: 'string' } }, required: ['body'] },
    run: async (a) => { const n = await api('POST', '/notes', a); return `Nota criada: ${n.title} (id ${n.id})`; },
  },
  {
    name: 'append_to_note',
    description: 'Acrescenta Markdown ao fim de uma nota (por id ou título; padrão: Inbox; "hoje" = nota do dia).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
    run: async (a) => {
      const n = await resolveNote(a);
      const sep = !n.body || n.body.endsWith('\n') ? '' : '\n';
      const u = await api('PUT', `/notes/${n.id}`, { body: n.body + sep + a.text });
      return `Adicionado a "${u.title}".`;
    },
  },
  {
    name: 'list_tasks',
    description: 'Lista tarefas (checklists de todas as notas). view: today | overdue | upcoming | open | done | all.',
    inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['today', 'overdue', 'upcoming', 'open', 'done', 'all'] } } },
    run: async ({ view }) => {
      const r = await api('GET', `/tasks?view=${view ?? 'open'}`);
      return r.length ? r.map(fmtTask).join('\n') : 'Nenhuma tarefa.';
    },
  },
  {
    name: 'add_task',
    description: `Adiciona uma tarefa (checkbox) à Inbox ou a uma nota, opcionalmente com lembrete. ${WHEN}`,
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, when: { type: 'string', description: 'quando lembrar' }, due: { type: 'string', description: 'prazo YYYY-MM-DD' }, note_title: { type: 'string' } }, required: ['text'] },
    run: async ({ text, when, due, note_title }) => {
      const noteId = note_title ? (await resolveNote({ title: note_title })).id : undefined;
      const r = await api('POST', '/tasks', { text, when, due, noteId });
      return `Tarefa criada em "${r.note.title}" (id ${r.task.id})` + (r.task.remindAt ? `, lembrete ${new Date(r.task.remindAt).toLocaleString('pt-BR')}` : '');
    },
  },
  {
    name: 'complete_task',
    description: 'Marca (ou desmarca, done=false) uma tarefa pelo id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, done: { type: 'boolean' } }, required: ['id'] },
    run: async ({ id, done }) => { const r = await api('POST', `/tasks/${id}/toggle`, { done: done ?? true }); return r.task ? `Tarefa "${r.task.text}" ${r.task.done ? 'concluída' : 'reaberta'}.` : 'OK'; },
  },
  {
    name: 'create_reminder',
    description: `Cria um lembrete avulso que notifica no Mac e no iPhone (ntfy). ${WHEN} repeat: daily | weekdays | weekly | monthly | yearly | expressão cron.`,
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, when: { type: 'string' }, repeat: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'when'] },
    run: async (a) => { const r = await api('POST', '/reminders', a); return `Lembrete "${r.title}" para ${new Date(r.remindAt).toLocaleString('pt-BR')}${r.repeat ? ` (repete: ${r.repeat})` : ''}.`; },
  },
  {
    name: 'list_reminders',
    description: 'Lista lembretes agendados e disparados.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const r = await api('GET', '/reminders?status=active');
      return r.length ? r.map((x: any) => `• ${x.title} — ${new Date(x.remindAt).toLocaleString('pt-BR')} [${x.status}]${x.repeat ? ` repete ${x.repeat}` : ''} (id ${x.id})`).join('\n') : 'Nenhum lembrete ativo.';
    },
  },
];

function reply(id: unknown, result?: unknown, error?: { code: number; message: string }) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n');
}

async function handle(msg: any) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notification
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'talos-brain', version: '0.1.0' },
        instructions: 'Segundo cérebro do usuário no Talos: notas em Markdown, checklists (tarefas) e lembretes que notificam no Mac e no iPhone.',
      });
    case 'ping': return reply(id, {});
    case 'tools/list': return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return reply(id, undefined, { code: -32602, message: `Ferramenta desconhecida: ${params?.name}` });
      try { return reply(id, { content: [{ type: 'text', text: await tool.run(params?.arguments ?? {}) }] }); }
      catch (e: any) { return reply(id, { content: [{ type: 'text', text: `Erro: ${e.message}` }], isError: true }); }
    }
    default: return reply(id, undefined, { code: -32601, message: `Método não suportado: ${method}` });
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg: any;
  try { msg = JSON.parse(line); } catch { return reply(null, undefined, { code: -32700, message: 'JSON inválido' }); }
  handle(msg).catch((e) => reply(msg?.id ?? null, undefined, { code: -32603, message: e.message }));
});
