import type { NodeDef } from './types.ts';
import { COMMON_FIELDS } from './types.ts';
import { runProc } from '../proc.ts';

const as = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export const outputNodes: NodeDef[] = [
  {
    type: 'output.slack', category: 'output', label: 'Mensagem no Slack', icon: 'number',
    description: 'Envia uma mensagem num canal do Slack.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'integration', label: 'Integração', type: 'integration', integrationTypes: ['slack'] },
      { key: 'channel', label: 'Canal (ID ou #nome)', type: 'string', required: true },
      { key: 'text', label: 'Texto', type: 'text', required: true, default: '{{input.text}}' },
      { key: 'threadTs', label: 'Responder na thread (ts)', type: 'string' },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const { secrets } = await ctx.services.integration(ctx.config.integration, ['slack']);
      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST', signal: ctx.signal,
        headers: { Authorization: `Bearer ${secrets.botToken}`, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ channel: ctx.config.channel, text: String(ctx.config.text ?? ''), thread_ts: ctx.config.threadTs || undefined }),
      });
      const body: any = await res.json();
      if (!body.ok) throw new Error(`Slack: ${body.error}`);
      return { output: { ts: body.ts, channel: body.channel } };
    },
  },
  {
    type: 'output.email', category: 'output', label: 'E-mail (Mail.app)', icon: 'envelope',
    description: 'Cria ou envia um e-mail pelo app Mail com sua conta configurada.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'to', label: 'Para', type: 'string', required: true },
      { key: 'subject', label: 'Assunto', type: 'string', required: true },
      { key: 'body', label: 'Corpo', type: 'text', default: '{{input.text}}' },
      { key: 'send', label: 'Enviar automaticamente (senão fica como rascunho aberto)', type: 'boolean', default: false },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const c = ctx.config;
      const body = typeof c.body === 'string' ? c.body : JSON.stringify(c.body, null, 2);
      const recipients = String(c.to).split(/[,;]/).map((s) => s.trim()).filter(Boolean)
        .map((addr) => `make new to recipient at end of to recipients with properties {address:"${as(addr)}"}`).join('\n');
      const script = `tell application "Mail"
  set m to make new outgoing message with properties {subject:"${as(String(c.subject))}", content:"${as(body)}", visible:${c.send ? 'false' : 'true'}}
  tell m
    ${recipients}
  end tell
  ${c.send ? 'send m' : 'activate'}
end tell`;
      const r = await runProc('/usr/bin/osascript', ['-e', script], { signal: ctx.signal });
      if (r.code !== 0) throw new Error(r.stderr.trim());
      return { output: { to: c.to, sent: !!c.send } };
    },
  },
];
