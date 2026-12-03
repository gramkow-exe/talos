import { readFile, writeFile, appendFile, readdir, stat, mkdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { NodeDef } from './types.ts';
import { COMMON_FIELDS } from './types.ts';
import { runProc } from '../proc.ts';

export const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, homedir());

export const systemNodes: NodeDef[] = [
  {
    type: 'system.shell', category: 'system', label: 'Comando shell', icon: 'terminal',
    description: 'Executa um comando no zsh. Saída em stdout/stderr/code.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'command', label: 'Comando', type: 'text', required: true, placeholder: 'git -C ~/repo pull' },
      { key: 'cwd', label: 'Pasta', type: 'path' },
      { key: 'env', label: 'Variáveis (JSON)', type: 'keyvalue' },
      { key: 'allowFailure', label: 'Não falhar se o código != 0', type: 'boolean', default: false },
      { key: 'parseJson', label: 'Interpretar stdout como JSON', type: 'boolean', default: false },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const c = ctx.config;
      const env = typeof c.env === 'object' && c.env ? Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, String(v)])) : {};
      ctx.log(`$ ${c.command}`);
      const r = await runProc('/bin/zsh', ['-c', String(c.command)], {
        cwd: c.cwd ? expandHome(c.cwd) : undefined, env, signal: ctx.signal,
        onStdout: (d) => ctx.log(d.trimEnd()), onStderr: (d) => ctx.log(`[stderr] ${d.trimEnd()}`),
      });
      if (r.code !== 0 && !c.allowFailure) throw new Error(`Código ${r.code}: ${(r.stderr || r.stdout).trim().slice(-500)}`);
      let stdout: any = r.stdout.trim();
      if (c.parseJson) { try { stdout = JSON.parse(stdout); } catch { throw new Error('stdout não é JSON válido'); } }
      return { output: { stdout, stderr: r.stderr.trim(), code: r.code } };
    },
  },
  {
    type: 'system.applescript', category: 'system', label: 'AppleScript / JXA', icon: 'applescript',
    description: 'Automatiza apps do Mac (Mail, Finder, Música, Safari…).',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'language', label: 'Linguagem', type: 'select', default: 'AppleScript', options: [{ value: 'AppleScript', label: 'AppleScript' }, { value: 'JavaScript', label: 'JavaScript (JXA)' }] },
      { key: 'script', label: 'Script', type: 'text', required: true },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const r = await runProc('/usr/bin/osascript', ['-l', ctx.config.language || 'AppleScript', '-e', String(ctx.config.script)], { signal: ctx.signal });
      if (r.code !== 0) throw new Error(r.stderr.trim());
      return { output: { result: r.stdout.trim() } };
    },
  },
  {
    type: 'system.shortcut', category: 'system', label: 'Rodar Atalho', icon: 'square.stack.3d.up',
    description: 'Executa um atalho do app Atalhos (Shortcuts).',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'name', label: 'Nome do atalho', type: 'string', required: true },
      { key: 'input', label: 'Entrada (texto)', type: 'text' },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const args = ['run', String(ctx.config.name)];
      let inFile: string | undefined;
      if (ctx.config.input) {
        inFile = join(tmpdir(), `talos-shortcut-${Date.now()}.txt`);
        await writeFile(inFile, typeof ctx.config.input === 'string' ? ctx.config.input : JSON.stringify(ctx.config.input));
        args.push('-i', inFile);
      }
      const outFile = join(tmpdir(), `talos-shortcut-out-${Date.now()}`);
      args.push('-o', outFile);
      const r = await runProc('/usr/bin/shortcuts', args, { signal: ctx.signal });
      if (r.code !== 0) throw new Error(r.stderr.trim() || `shortcuts saiu com ${r.code}`);
      const result = await readFile(outFile, 'utf8').catch(() => '');
      return { output: { result } };
    },
  },
  {
    type: 'system.file', category: 'system', label: 'Arquivo', icon: 'doc.text',
    description: 'Ler, escrever, anexar ou listar arquivos.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'operation', label: 'Operação', type: 'select', default: 'read', options: [
        { value: 'read', label: 'Ler' }, { value: 'write', label: 'Escrever' }, { value: 'append', label: 'Anexar' }, { value: 'list', label: 'Listar pasta' }] },
      { key: 'path', label: 'Caminho', type: 'path', required: true },
      { key: 'content', label: 'Conteúdo (escrever/anexar)', type: 'text' },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const c = ctx.config;
      const path = expandHome(String(c.path));
      const content = typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? '', null, 2);
      switch (c.operation) {
        case 'write': await mkdir(dirname(path), { recursive: true }); await writeFile(path, content); return { output: { path, bytes: content.length } };
        case 'append': await mkdir(dirname(path), { recursive: true }); await appendFile(path, content.endsWith('\n') ? content : content + '\n'); return { output: { path } };
        case 'list': {
          const names = await readdir(path);
          const files = await Promise.all(names.filter((n) => !n.startsWith('.')).map(async (name) => {
            const s = await stat(join(path, name)).catch(() => null);
            return { name, path: join(path, name), isDir: !!s?.isDirectory(), size: s?.size ?? 0, modifiedAt: s?.mtime.toISOString() };
          }));
          return { output: { files, count: files.length } };
        }
        default: {
          const text = await readFile(path, 'utf8');
          let json: any; try { json = JSON.parse(text); } catch { /* not json */ }
          return { output: { path, text, json } };
        }
      }
    },
  },
  {
    type: 'system.open', category: 'system', label: 'Abrir URL / app', icon: 'arrow.up.forward.app',
    description: 'Abre uma URL, arquivo ou aplicativo.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'target', label: 'URL, arquivo ou nome do app', type: 'string', required: true },
      { key: 'isApp', label: 'É um aplicativo', type: 'boolean', default: false },
    ],
    async run(ctx) {
      const t = expandHome(String(ctx.config.target));
      const r = await runProc('/usr/bin/open', ctx.config.isApp ? ['-a', t] : [t]);
      if (r.code !== 0) throw new Error(r.stderr.trim());
      return { output: { opened: t } };
    },
  },
];
