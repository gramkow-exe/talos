import vm from 'node:vm';
import type { NodeContext, NodeDef } from './types.ts';
import { COMMON_FIELDS } from './types.ts';

/** Evaluate user JS (expression or async body) in a sandbox with the run scope. */
export async function evalJs(code: string, ctx: NodeContext, mode: 'expr' | 'body'): Promise<any> {
  const logs: string[] = [];
  const sandbox = {
    input: ctx.input, trigger: ctx.scope.trigger, steps: ctx.scope.steps, vars: ctx.vars,
    item: ctx.scope.item, index: ctx.scope.index, run: ctx.scope.run,
    console: { log: (...a: any[]) => { const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); logs.push(s); ctx.log(s); } },
    fetch, URL, URLSearchParams, setTimeout, clearTimeout, structuredClone, Buffer,
  };
  const src = mode === 'expr' ? `(${code})` : `(async () => {\n${code}\n})()`;
  const script = new vm.Script(src, { filename: `${ctx.node.name}.js` });
  return await script.runInNewContext(sandbox, { timeout: 5000 });
}

export const logicNodes: NodeDef[] = [
  {
    type: 'logic.if', category: 'logic', label: 'Se (If)', icon: 'arrow.triangle.branch',
    description: 'Ramifica conforme uma condição JavaScript.',
    inputs: true, outputs: ['true', 'false'],
    fields: [{ key: 'condition', label: 'Condição (JS)', type: 'code', required: true, placeholder: 'input.status === 200 && input.body.length > 0' }],
    async run(ctx) {
      const ok = !!(await evalJs(String(ctx.rawConfig.condition || 'false'), ctx, 'expr'));
      ctx.log(`condição = ${ok}`);
      return { output: ctx.input, ports: [ok ? 'true' : 'false'] };
    },
  },
  {
    type: 'logic.switch', category: 'logic', label: 'Switch', icon: 'arrow.triangle.swap',
    description: 'Escolhe uma saída pelo valor de uma expressão.',
    inputs: true, outputs: ['default'], dynamicOutputs: { field: 'cases', extra: ['default'] },
    fields: [
      { key: 'value', label: 'Valor (JS)', type: 'code', required: true, placeholder: 'input.priority' },
      { key: 'cases', label: 'Casos (um por linha)', type: 'list', default: ['alta', 'baixa'] },
    ],
    async run(ctx) {
      const v = String(await evalJs(String(ctx.rawConfig.value), ctx, 'expr'));
      const cases: string[] = Array.isArray(ctx.rawConfig.cases) ? ctx.rawConfig.cases.map((x: any) => String(x).trim()).filter(Boolean) : [];
      const port = cases.includes(v) ? v : 'default';
      ctx.log(`valor = ${v} → ${port}`);
      return { output: ctx.input, ports: [port] };
    },
  },
  {
    type: 'logic.loop', category: 'logic', label: 'Para cada (Loop)', icon: 'repeat',
    description: 'Executa o ramo "each" para cada item; "done" recebe todos os resultados.',
    inputs: true, outputs: ['each', 'done'],
    fields: [
      { key: 'items', label: 'Itens', type: 'string', required: true, default: '{{input}}', help: 'Lista, número (repetições) ou texto (um por linha). Dentro do loop: {{item}} e {{index}}' },
      { key: 'parallel', label: 'Paralelismo', type: 'number', default: 1 },
      { key: 'maxItems', label: 'Máx. de itens', type: 'number', default: 1000 },
      ...COMMON_FIELDS,
    ],
    // executed by the engine
  },
  {
    type: 'logic.merge', category: 'logic', label: 'Juntar (Merge)', icon: 'arrow.triangle.merge',
    description: 'Espera todos os ramos ativos e junta as saídas por nome do nó.',
    inputs: true, outputs: ['out'], fields: [],
    async run(ctx) { return { output: ctx.input }; },
  },
  {
    type: 'logic.wait', category: 'logic', label: 'Esperar', icon: 'hourglass',
    description: 'Pausa por um tempo ou até um horário.',
    inputs: true, outputs: ['out'], noTimeout: true,
    fields: [
      { key: 'seconds', label: 'Segundos', type: 'number', default: 60 },
      { key: 'until', label: 'Ou até (ISO / HH:MM)', type: 'string', placeholder: '18:00' },
    ],
    async run(ctx) {
      let ms = (Number(ctx.config.seconds) || 0) * 1000;
      if (ctx.config.until) {
        const u = String(ctx.config.until);
        let target = new Date(u);
        if (/^\d{1,2}:\d{2}$/.test(u)) {
          const [h, m] = u.split(':').map(Number);
          target = new Date(); target.setHours(h, m, 0, 0);
          if (target.getTime() < Date.now()) target.setDate(target.getDate() + 1);
        }
        if (!isNaN(target.getTime())) ms = target.getTime() - Date.now();
      }
      ctx.log(`esperando ${Math.round(ms / 1000)}s`);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, Math.max(0, ms));
        ctx.signal.addEventListener('abort', () => { clearTimeout(t); reject(ctx.signal.reason); }, { once: true });
      });
      return { output: ctx.input };
    },
  },
  {
    type: 'logic.set', category: 'logic', label: 'Definir variáveis', icon: 'equal.square',
    description: 'Define {{vars.nome}} usando templates.',
    inputs: true, outputs: ['out'],
    fields: [{ key: 'values', label: 'Valores (JSON)', type: 'keyvalue', required: true, default: { nome: '{{input.text}}' } }],
    async run(ctx) {
      let v = ctx.config.values;
      if (typeof v === 'string') v = JSON.parse(v);
      Object.assign(ctx.vars, v ?? {});
      return { output: { ...(v ?? {}) } };
    },
  },
  {
    type: 'logic.code', category: 'logic', label: 'Código JS', icon: 'curlybraces',
    description: 'Transforma dados com JavaScript (async). Use return.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'code', label: 'Código', type: 'code', required: true, default: 'return { total: input.items?.length ?? 0 };' },
      ...COMMON_FIELDS,
    ],
    async run(ctx) { return { output: await evalJs(String(ctx.rawConfig.code ?? ''), ctx, 'body') }; },
  },
  {
    type: 'logic.stop', category: 'logic', label: 'Parar', icon: 'stop.circle',
    description: 'Encerra o fluxo (com erro opcional).',
    inputs: true, outputs: [],
    fields: [
      { key: 'error', label: 'Encerrar como erro', type: 'boolean', default: false },
      { key: 'message', label: 'Mensagem', type: 'string' },
    ],
    async run(ctx) {
      if (ctx.config.error) throw new Error(ctx.config.message || 'Parado pelo fluxo');
      return { output: { stopped: true, message: ctx.config.message ?? '' }, ports: [] };
    },
  },
];
