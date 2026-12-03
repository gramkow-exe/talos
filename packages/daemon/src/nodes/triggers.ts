import type { NodeDef } from './types.ts';

const CATCH_UP = [
  { value: 'run_once', label: 'Rodar uma vez ao ligar (recomendado)' },
  { value: 'run_all', label: 'Rodar todas as perdidas' },
  { value: 'skip', label: 'Ignorar perdidas' },
];

export const triggerNodes: NodeDef[] = [
  {
    type: 'trigger.manual', category: 'trigger', label: 'Manual', icon: 'hand.tap',
    description: 'Executar pelo app, menubar, CLI, Atalhos ou talos://run/<id>.',
    inputs: false, outputs: ['out'],
    fields: [{ key: 'inputFields', label: 'Campos pedidos ao executar (JSON)', type: 'json', default: [], help: '[{"key":"url","label":"URL","type":"string"}]' }],
  },
  {
    type: 'trigger.schedule', category: 'trigger', label: 'Agendamento', icon: 'clock',
    description: 'Cron ou intervalo. Execuções perdidas (Mac desligado/dormindo) rodam ao ligar.',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'cron', label: 'Cron', type: 'cron', required: true, default: '0 9 * * 1-5', help: 'min hora dia mês dia-semana' },
      { key: 'timezone', label: 'Fuso horário', type: 'string', placeholder: 'America/Sao_Paulo' },
      { key: 'catchUp', label: 'Execuções perdidas', type: 'select', default: 'run_once', options: CATCH_UP },
      { key: 'catchUpWindowHours', label: 'Janela de recuperação (h)', type: 'number', default: 24 },
    ],
  },
  {
    type: 'trigger.webhook', category: 'trigger', label: 'Webhook', icon: 'antenna.radiowaves.left.and.right',
    description: 'Uma chamada HTTP (POST/GET) inicia o fluxo. Os campos do JSON enviado viram {{trigger.campo}}.',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'key', label: 'Chave secreta', type: 'string', help: 'Gerada automaticamente se vazia' },
      { key: 'respond', label: 'Resposta', type: 'select', default: 'immediate', options: [
        { value: 'immediate', label: 'Imediata (202 + id da execução)' },
        { value: 'wait', label: 'Aguardar resultado do fluxo' }] },
    ],
  },
  {
    type: 'trigger.file', category: 'trigger', label: 'Arquivo / pasta', icon: 'folder.badge.gearshape',
    description: 'Dispara quando arquivos são criados/alterados/removidos numa pasta.',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'path', label: 'Pasta', type: 'path', required: true, placeholder: '~/Downloads' },
      { key: 'pattern', label: 'Filtro (glob)', type: 'string', placeholder: '*.pdf' },
      { key: 'events', label: 'Eventos', type: 'select', default: 'add', options: [
        { value: 'add', label: 'Criado' }, { value: 'change', label: 'Alterado' }, { value: 'unlink', label: 'Removido' }, { value: 'all', label: 'Todos' }] },
      { key: 'recursive', label: 'Incluir subpastas', type: 'boolean', default: false },
      { key: 'debounceMs', label: 'Debounce (ms)', type: 'number', default: 1500 },
    ],
  },
  {
    type: 'trigger.system', category: 'trigger', label: 'Evento do sistema', icon: 'desktopcomputer',
    description: 'Mac ligou, acordou, tela desbloqueada, rede conectada, app aberto/fechado.',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'event', label: 'Evento', type: 'select', required: true, default: 'startup', options: [
        { value: 'startup', label: 'Mac ligou / login' }, { value: 'wake', label: 'Acordou do repouso' },
        { value: 'screen_unlocked', label: 'Tela desbloqueada' }, { value: 'network_up', label: 'Rede conectada' },
        { value: 'app_launched', label: 'App aberto' }, { value: 'app_quit', label: 'App fechado' }] },
      { key: 'app', label: 'Nome do app (para eventos de app)', type: 'string', placeholder: 'Slack' },
      { key: 'cooldownMin', label: 'Intervalo mínimo entre disparos (min)', type: 'number', default: 0 },
    ],
  },
  {
    type: 'trigger.flow', category: 'trigger', label: 'Outro fluxo terminou', icon: 'arrow.triangle.branch',
    description: 'Encadeia fluxos: dispara quando outro fluxo termina.',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'flowId', label: 'Fluxo', type: 'flow', required: true },
      { key: 'on', label: 'Quando', type: 'select', default: 'success', options: [
        { value: 'success', label: 'Sucesso' }, { value: 'error', label: 'Erro' }, { value: 'any', label: 'Qualquer' }] },
    ],
  },
  {
    type: 'trigger.github', category: 'trigger', label: 'GitHub', icon: 'chevron.left.forwardslash.chevron.right',
    description: 'PR aberto/mergeado, push, issue, CI concluído, release (polling local).',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'integration', label: 'Integração', type: 'integration', integrationTypes: ['github'] },
      { key: 'repo', label: 'Repositório', type: 'string', required: true, placeholder: 'dono/repo' },
      { key: 'event', label: 'Evento', type: 'select', required: true, default: 'pr_opened', options: [
        { value: 'pr_opened', label: 'Pull request aberto' }, { value: 'pr_merged', label: 'Pull request mergeado' },
        { value: 'pr_review_requested', label: 'Review solicitado a mim' },
        { value: 'push', label: 'Push (novo commit na branch)' }, { value: 'issue_opened', label: 'Issue aberta' },
        { value: 'issue_labeled', label: 'Issue/PR com label' },
        { value: 'workflow_completed', label: 'CI (workflow) concluído' }, { value: 'release', label: 'Release publicada' }] },
      { key: 'branch', label: 'Branch (push/CI)', type: 'string', placeholder: 'main' },
      { key: 'label', label: 'Label (issue_labeled)', type: 'string' },
      { key: 'intervalMin', label: 'Verificar a cada (min)', type: 'number', default: 5 },
    ],
  },
  {
    type: 'trigger.slack', category: 'trigger', label: 'Slack', icon: 'number',
    description: 'Nova mensagem em canal (opcionalmente contendo um texto).',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'integration', label: 'Integração', type: 'integration', integrationTypes: ['slack'] },
      { key: 'channel', label: 'ID do canal', type: 'string', required: true, placeholder: 'C0123456' },
      { key: 'contains', label: 'Contém (opcional)', type: 'string' },
      { key: 'intervalMin', label: 'Verificar a cada (min)', type: 'number', default: 2 },
    ],
  },
  {
    type: 'trigger.linear', category: 'trigger', label: 'Linear', icon: 'line.3.horizontal.decrease.circle',
    description: 'Issue criada ou mudança de status.',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'integration', label: 'Integração', type: 'integration', integrationTypes: ['linear'] },
      { key: 'event', label: 'Evento', type: 'select', default: 'issue_created', options: [
        { value: 'issue_created', label: 'Issue criada' }, { value: 'status_changed', label: 'Status alterado' }] },
      { key: 'team', label: 'Chave do time (opcional)', type: 'string', placeholder: 'ENG' },
      { key: 'intervalMin', label: 'Verificar a cada (min)', type: 'number', default: 5 },
    ],
  },
  {
    type: 'trigger.poll', category: 'trigger', label: 'Polling HTTP', icon: 'arrow.clockwise.icloud',
    description: 'Consulta uma URL periodicamente e dispara para itens novos ou quando o conteúdo muda (Sentry, PagerDuty, RSS…).',
    inputs: false, outputs: ['out'],
    fields: [
      { key: 'integration', label: 'Integração (auth)', type: 'integration', integrationTypes: ['http', 'github', 'slack', 'linear'] },
      { key: 'url', label: 'URL', type: 'string', required: true },
      { key: 'mode', label: 'Disparar quando', type: 'select', default: 'new_items', options: [
        { value: 'new_items', label: 'Surgirem itens novos numa lista' }, { value: 'changed', label: 'Resposta mudar' }] },
      { key: 'itemsPath', label: 'Caminho da lista (ex.: data.items)', type: 'string' },
      { key: 'idField', label: 'Campo id do item', type: 'string', default: 'id' },
      { key: 'intervalMin', label: 'Verificar a cada (min)', type: 'number', default: 5 },
    ],
  },
];

/** Realistic example payload for a trigger, used by "Executar agora / Testar". */
export function samplePayload(type: string, c: Record<string, any> = {}): any {
  const now = new Date().toISOString();
  switch (type) {
    case 'trigger.manual': {
      const fields = Array.isArray(c.inputFields) ? c.inputFields : [];
      return Object.fromEntries(fields.map((f: any) => [f.key, f.placeholder ?? '']));
    }
    case 'trigger.schedule': return { scheduledFor: now, firedAt: now, catchUp: false };
    case 'trigger.webhook': {
      const body = { url: 'https://example.com', mensagem: 'Teste do Talos' };
      return { ...body, method: 'POST', body, query: {}, headers: { 'content-type': 'application/json' } };
    }
    case 'trigger.file': {
      const dir = String(c.path || '~/Downloads');
      const ext = String(c.pattern || '*.pdf').split(',')[0].trim().replace('*', '') || '.txt';
      const name = `exemplo${ext.startsWith('.') ? ext : '.' + ext}`;
      return { event: c.events && c.events !== 'all' ? c.events : 'add', path: `${dir.replace(/\/$/, '')}/${name}`, name, dir, size: 1024 };
    }
    case 'trigger.system': return { event: c.event || 'startup', app: c.app || undefined, at: now };
    case 'trigger.flow': return { runId: 'run_exemplo', flowId: c.flowId ?? '', flowName: 'Fluxo anterior', status: c.on === 'error' ? 'error' : 'success', output: { text: 'Saída do fluxo anterior' }, error: null };
    case 'trigger.github': {
      const repo = c.repo || 'dono/repo';
      if (c.event === 'push') return { sha: 'abc1234', commit: { message: 'feat: exemplo de commit', author: { name: 'Dev' } }, html_url: `https://github.com/${repo}/commit/abc1234` };
      if (c.event === 'workflow_completed') return { id: 1, name: 'CI', conclusion: 'failure', head_branch: c.branch || 'main', html_url: `https://github.com/${repo}/actions/runs/1` };
      if (c.event === 'release') return { id: 1, tag_name: 'v1.2.0', name: 'v1.2.0', body: 'Notas da versão', html_url: `https://github.com/${repo}/releases/tag/v1.2.0` };
      return { id: 1, number: 42, title: 'Exemplo: corrige cálculo de impostos', body: 'Descrição do PR/issue de exemplo', user: { login: 'dev' }, html_url: `https://github.com/${repo}/pull/42`, labels: c.label ? [{ name: c.label }] : [] };
    }
    case 'trigger.slack': return { ts: '1733050000.000100', text: c.contains ? `mensagem com ${c.contains}` : 'Mensagem de exemplo no canal', user: 'U000EXEMPLO', channel: c.channel ?? 'C000' };
    case 'trigger.linear': return { id: 'issue_exemplo', identifier: `${c.team || 'ENG'}-123`, title: 'Exemplo de issue', description: 'Descrição', url: 'https://linear.app', priority: 2, state: { name: 'Todo', type: 'unstarted' }, previousState: c.event === 'status_changed' ? 'Backlog' : undefined };
    case 'trigger.poll': return c.mode === 'changed' ? { exemplo: 'conteúdo novo' } : { id: 'item_exemplo', title: 'Item de exemplo' };
    default: return {};
  }
}
