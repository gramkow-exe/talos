import type { NodeDef } from './types.ts';
import type { FieldDef } from '../types.ts';

function expiry(hours: any): string | null {
  const h = Number(hours);
  return h > 0 ? new Date(Date.now() + h * 3600_000).toISOString() : null;
}

export const humanNodes: NodeDef[] = [
  {
    type: 'human.approval', category: 'human', label: 'Aprovação', icon: 'checkmark.shield',
    description: 'Pausa e pede aprovação (notificação + modal). Saídas aprovado/rejeitado.',
    inputs: true, outputs: ['approved', 'rejected'], noTimeout: true,
    fields: [
      { key: 'title', label: 'Título', type: 'string', required: true, default: 'Aprovar ação?' },
      { key: 'message', label: 'Mensagem (markdown)', type: 'text', default: '{{input.text}}' },
      { key: 'expiresHours', label: 'Expira em (h)', type: 'number', help: 'Vazio = nunca' },
      { key: 'onExpire', label: 'Ao expirar', type: 'select', default: 'reject', options: [{ value: 'reject', label: 'Rejeitar' }, { value: 'approve', label: 'Aprovar' }] },
    ],
    async run(ctx) {
      const ap = await ctx.services.requestHuman('approval', {
        title: String(ctx.config.title ?? 'Aprovar?'), message: String(ctx.config.message ?? ''),
        expiresAt: expiry(ctx.config.expiresHours), blocking: true,
      });
      let approved = ap.status === 'approved';
      if (ap.status === 'expired') approved = ctx.config.onExpire === 'approve';
      ctx.log(`${approved ? 'Aprovado' : 'Rejeitado'}${ap.response?.comment ? `: ${ap.response.comment}` : ''}`);
      return { output: { approved, comment: ap.response?.comment ?? '', status: ap.status, input: ctx.input }, ports: [approved ? 'approved' : 'rejected'] };
    },
  },
  {
    type: 'human.form', category: 'human', label: 'Formulário', icon: 'list.bullet.rectangle',
    description: 'Pede informações ao usuário num modal e continua com as respostas.',
    inputs: true, outputs: ['out'], noTimeout: true,
    fields: [
      { key: 'title', label: 'Título', type: 'string', required: true, default: 'Preciso de informações' },
      { key: 'message', label: 'Mensagem', type: 'text' },
      { key: 'fields', label: 'Campos (JSON)', type: 'json', required: true, default: [{ key: 'resposta', label: 'Resposta', type: 'text' }] },
      { key: 'expiresHours', label: 'Expira em (h)', type: 'number' },
    ],
    async run(ctx) {
      let fields: FieldDef[] = ctx.config.fields;
      if (typeof fields === 'string') fields = JSON.parse(fields);
      const ap = await ctx.services.requestHuman('form', {
        title: String(ctx.config.title), message: String(ctx.config.message ?? ''), fields,
        expiresAt: expiry(ctx.config.expiresHours), blocking: true,
      });
      if (ap.status !== 'submitted') throw new Error(`Formulário ${ap.status === 'expired' ? 'expirou' : 'foi descartado'}`);
      return { output: ap.response?.values ?? {} };
    },
  },
  {
    type: 'human.notify', category: 'human', label: 'Notificação', icon: 'bell.badge',
    description: 'Mostra uma notificação do macOS.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'title', label: 'Título', type: 'string', required: true, default: '{{run.flowName}}' },
      { key: 'message', label: 'Mensagem', type: 'text', default: '{{input.text}}' },
      { key: 'sound', label: 'Som', type: 'boolean', default: true },
    ],
    async run(ctx) {
      const msg = typeof ctx.config.message === 'string' ? ctx.config.message : JSON.stringify(ctx.config.message);
      ctx.services.notify(String(ctx.config.title), msg ?? '', !!ctx.config.sound);
      return { output: ctx.input };
    },
  },
  {
    type: 'human.result', category: 'human', label: 'Mostrar resultado', icon: 'macwindow',
    description: 'Abre um modal no app com o resultado (markdown, imagem).',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'title', label: 'Título', type: 'string', required: true, default: '{{run.flowName}}' },
      { key: 'content', label: 'Conteúdo (markdown)', type: 'text', default: '{{input.text}}' },
      { key: 'image', label: 'Imagem (caminho, opcional)', type: 'path' },
    ],
    async run(ctx) {
      let content = typeof ctx.config.content === 'string' ? ctx.config.content : '```json\n' + JSON.stringify(ctx.config.content, null, 2) + '\n```';
      // Structured blocks from previous nodes (e.g. Code returning { blocks: [...] }) are rendered as widgets.
      const blocks = Array.isArray(ctx.input?.blocks) ? ctx.input.blocks : [];
      for (const b of blocks) {
        if (b && typeof b === 'object' && typeof b.type === 'string') content += `\n\n\`\`\`${b.type}\n${JSON.stringify(b)}\n\`\`\``;
      }
      await ctx.services.requestHuman('result', {
        title: String(ctx.config.title), message: content,
        fields: ctx.config.image ? [{ key: 'image', label: String(ctx.config.image), type: 'path' }] : [],
        blocking: false,
      });
      return { output: ctx.input };
    },
  },
];
