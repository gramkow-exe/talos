import type { NodeContext, NodeDef, NodeResult } from './types.ts';
import { COMMON_FIELDS } from './types.ts';
import { runAgentCli } from '../agents.ts';
import type { FieldDef } from '../types.ts';
import { noteContext } from './brain.ts';



type Agent = 'claude_code' | 'cursor_agent' | 'grok';

const FENCE = '```';
/** Teaches agents the rich response format rendered natively by the Talos app (same contract as Atena). */
export const RICH_OUTPUT_GUIDE = `# Formato da resposta (renderizada no app Talos)
- Português do Brasil, direto. As 1–2 primeiras frases respondem o essencial.
- Markdown leve: títulos curtos (##), listas, **negrito**, tabelas markdown pequenas, citações.
- Destaques: "> [!NOTE]", "> [!TIP]", "> [!WARNING]" ou "> [!IMPORTANT]" na primeira linha de uma citação.
- Quando houver números que ganham com visualização, use blocos JSON cercados (JSON válido, sem comentários):

${FENCE}kpi
{"titulo":"Faturamento","valor":152340.5,"formato":"moeda","subtitulo":"novembro","comparacao":{"rotulo":"vs. outubro","valor":120000,"variacao":0.27},"meta":{"valor":200000,"atingido":0.76}}
${FENCE}

${FENCE}chart
{"titulo":"Vendas por dia","grafico":"barra","formato":"moeda","rotulos":["25/11","26/11"],"series":[{"nome":"Vendido","valores":[98000,152340.5]}]}
${FENCE}

${FENCE}table
{"titulo":"Top clientes","colunas":[{"chave":"cliente","rotulo":"Cliente"},{"chave":"valor","rotulo":"Valor","tipo":"moeda"}],"linhas":[{"cliente":"ACME","valor":1200}],"total":{"cliente":"Total","valor":1200}}
${FENCE}

- grafico: "barra" (comparar categorias), "linha" (evolução no tempo), "rosca" (partes de um todo; 1 série).
- formato/tipo: "moeda" (BRL), "numero", "percentual" (fração: 0.125 = 12,5%), "texto", "data" (AAAA-MM-DD).
- Vários "kpi" seguidos aparecem lado a lado. Use blocos só quando ajudam; não repita em texto os dados de um bloco.
- Nunca invente números: use apenas dados que você leu ou calculou.`;

export function extractJson(text: string): any {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fence?.[1], text];
  for (const c of candidates) {
    if (!c) continue;
    try { return JSON.parse(c.trim()); } catch { /* next */ }
    const m = c.match(/[\[{][\s\S]*[\]}]/);
    if (m) { try { return JSON.parse(m[0]); } catch { /* next */ } }
  }
  return undefined;
}

async function runAgent(agent: Agent, ctx: NodeContext): Promise<NodeResult> {
  const c = ctx.config;
  const { integration, secrets } = await ctx.services.integration(c.integration, [agent]);
  const skill = ctx.services.skill(c.skill);
  let prompt = String(c.prompt ?? '').trim();
  if (!prompt) throw new Error('Prompt vazio');
  if (c.includeInput && ctx.input !== undefined && ctx.input !== null) {
    prompt += `\n\n<entrada>\n${typeof ctx.input === 'string' ? ctx.input : JSON.stringify(ctx.input, null, 2)}\n</entrada>`;
  }
  const notes = noteContext(ctx.services.brain, c.contextNotes, ctx.log);
  if (notes) prompt += `\n\n${notes}`;
  if (c.expectJson) prompt += '\n\nResponda SOMENTE com JSON válido, sem texto extra.';
  const parts: string[] = [];
  if (skill) parts.push(`# Skill: ${skill.name}\n${skill.instructions}`);
  if (c.richOutput !== false && !c.expectJson) parts.push(RICH_OUTPUT_GUIDE);

  const r = await runAgentCli({
    agent, integration, secrets, prompt, systemExtra: parts.join('\n\n'),
    cwd: c.cwd, model: c.model, permissionMode: c.permissionMode, allowedTools: c.allowedTools, browser: !!c.browser, brain: !!c.brain,
    maxTurns: c.maxTurns ? Number(c.maxTurns) : undefined, resume: c.resumeSession || undefined,
    force: !!c.force, trust: c.trust, signal: ctx.signal, log: ctx.log,
  });
  const output: Record<string, any> = { text: r.text, sessionId: r.sessionId, durationMs: r.durationMs, agent: integration.name };
  if (r.transcript) output.transcript = r.transcript;
  if (r.costUsd !== undefined) output.costUsd = r.costUsd;
  if (c.expectJson) {
    output.json = extractJson(r.text);
    if (output.json === undefined) throw new Error('A resposta não contém JSON válido');
  }
  return { output };
}

const agentFields = (agent: Agent, extra: FieldDef[] = []): FieldDef[] => [
  { key: 'integration', label: 'Integração', type: 'integration', integrationTypes: [agent] },
  { key: 'skill', label: 'Skill', type: 'skill' },
  { key: 'prompt', label: 'Prompt', type: 'text', required: true, placeholder: 'Use {{input}}, {{trigger.body}}, {{steps.Nome.text}}…' },
  { key: 'contextNotes', label: 'Notas de contexto (segundo cérebro)', type: 'text', placeholder: 'Daily > ontem',
    help: 'Uma nota por linha: "Título" ou "Título > seção" (ontem, hoje, 01/12…). O conteúdo vai junto com o prompt.' },
  { key: 'includeInput', label: 'Anexar entrada do passo anterior ao prompt', type: 'boolean', default: false },
  { key: 'richOutput', label: 'Resposta rica (gráficos, tabelas, KPIs)', type: 'boolean', default: true, help: 'Ensina o agente a responder com blocos que o app desenha nativamente' },
  { key: 'cwd', label: 'Pasta de trabalho', type: 'path', placeholder: 'repositório / pasta' },
  { key: 'model', label: 'Modelo', type: 'string', placeholder: 'padrão da integração' },
  ...extra,
  { key: 'expectJson', label: 'Esperar resposta em JSON (output.json)', type: 'boolean', default: false },
  { key: 'resumeSession', label: 'Retomar sessão (id)', type: 'string' },
  ...COMMON_FIELDS,
];

const PERMS = [
  { value: '', label: 'Padrão da integração' }, { value: 'default', label: 'Padrão' }, { value: 'acceptEdits', label: 'Aceitar edições' },
  { value: 'plan', label: 'Somente leitura (plan)' }, { value: 'bypassPermissions', label: 'Sem restrições' },
];

export const aiNodes: NodeDef[] = [
  {
    type: 'ai.claude', category: 'ai', label: 'Claude Code', icon: 'sparkles',
    description: 'Executa um prompt com Claude Code (ferramentas, arquivos, MCPs).',
    inputs: true, outputs: ['out'],
    fields: agentFields('claude_code', [
      { key: 'permissionMode', label: 'Permissões', type: 'select', default: '', options: PERMS },
      { key: 'allowedTools', label: 'Ferramentas permitidas', type: 'string', placeholder: 'Read,Grep,Bash(git *),WebFetch' },
      { key: 'browser', label: 'Dar acesso ao navegador (Playwright MCP)', type: 'boolean', default: false },
      { key: 'brain', label: 'Dar acesso ao segundo cérebro (notas, tarefas, lembretes)', type: 'boolean', default: false },
      { key: 'maxTurns', label: 'Máx. de turnos', type: 'number' },
    ]),
    run: (ctx) => runAgent('claude_code', ctx),
  },
  {
    type: 'ai.cursor', category: 'ai', label: 'Cursor Agent', icon: 'cursorarrow.rays',
    description: 'Executa um prompt com o Cursor Agent CLI.',
    inputs: true, outputs: ['out'],
    fields: agentFields('cursor_agent', [
      { key: 'trust', label: 'Confiar na pasta de trabalho (--trust)', type: 'boolean', default: true, help: 'Necessário para rodar em segundo plano sem o prompt “Workspace Trust”' },
      { key: 'force', label: 'Permitir comandos sem confirmação (--force)', type: 'boolean', default: false },
    ]),
    run: (ctx) => runAgent('cursor_agent', ctx),
  },
  {
    type: 'ai.grok', category: 'ai', label: 'Grok', icon: 'bolt.horizontal',
    description: 'Executa um prompt com o Grok Build CLI.',
    inputs: true, outputs: ['out'],
    fields: agentFields('grok', [
      { key: 'permissionMode', label: 'Permissões', type: 'select', default: '', options: PERMS },
      { key: 'maxTurns', label: 'Máx. de turnos', type: 'number' },
    ]),
    run: (ctx) => runAgent('grok', ctx),
  },
];
