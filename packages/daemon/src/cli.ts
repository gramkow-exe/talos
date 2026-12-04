// talos — command line for the daemon: service management, export/import, runs.
import { writeFileSync, existsSync, unlinkSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import {
  DAEMON_ROOT, LAUNCH_AGENT_LABEL, LAUNCH_AGENT_PATH, LOG_DIR, PORT, HOST, WORKSPACE_DIR, ensureDirs, getToken,
} from './paths.ts';
import { richPath } from './proc.ts';

const uid = process.getuid?.() ?? 501;
const domain = `gui/${uid}`;
const base = `http://${HOST}:${PORT}`;

async function api(method: string, path: string, body?: any) {
  const res = await fetch(base + path, {
    method, headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new Error(`daemon não está rodando em ${base}. Use: talos service install (ou talos start)`); });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

function plist(): string {
  const node = process.execPath;
  const main = join(DAEMON_ROOT, 'src/main.ts');
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${esc(node)}</string>
    <string>--disable-warning=ExperimentalWarning</string>
    <string>${esc(main)}</string>
  </array>
  <key>WorkingDirectory</key><string>${esc(DAEMON_ROOT)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${esc(richPath())}</string>
    <key>HOME</key><string>${esc(homedir())}</string>
  </dict>
  <key>StandardOutPath</key><string>${esc(join(LOG_DIR, 'daemon.log'))}</string>
  <key>StandardErrorPath</key><string>${esc(join(LOG_DIR, 'daemon.log'))}</string>
</dict>
</plist>
`;
}

function launchctl(...args: string[]) {
  return spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
}

async function waitHealthy(ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(base + '/health'); if (r.ok) return true; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const commands: Record<string, (args: string[]) => Promise<void> | void> = {
  async start() { await import('./main.ts'); },

  async 'service'([sub]) {
    ensureDirs();
    switch (sub) {
      case 'install': {
        if (uid === 0) throw new Error('não use sudo: o daemon é um LaunchAgent do seu usuário (rode sem sudo)');
        mkdirSync(dirname(LAUNCH_AGENT_PATH), { recursive: true });
        launchctl('bootout', `${domain}/${LAUNCH_AGENT_LABEL}`);
        writeFileSync(LAUNCH_AGENT_PATH, plist());
        const r = launchctl('bootstrap', domain, LAUNCH_AGENT_PATH);
        if (r.status !== 0 && !/already/i.test(r.stderr)) throw new Error(`launchctl bootstrap: ${r.stderr}`);
        launchctl('enable', `${domain}/${LAUNCH_AGENT_LABEL}`);
        launchctl('kickstart', '-k', `${domain}/${LAUNCH_AGENT_LABEL}`);
        console.log(`✓ LaunchAgent instalado: ${LAUNCH_AGENT_PATH}`);
        console.log(`  Node: ${process.execPath}`);
        console.log((await waitHealthy()) ? `✓ talosd rodando em ${base}` : `⚠ talosd não respondeu; veja ${join(LOG_DIR, 'daemon.log')}`);
        return;
      }
      case 'uninstall':
        launchctl('bootout', `${domain}/${LAUNCH_AGENT_LABEL}`);
        if (existsSync(LAUNCH_AGENT_PATH)) unlinkSync(LAUNCH_AGENT_PATH);
        console.log('✓ LaunchAgent removido');
        return;
      case 'restart':
        launchctl('kickstart', '-k', `${domain}/${LAUNCH_AGENT_LABEL}`);
        console.log((await waitHealthy()) ? '✓ reiniciado' : '⚠ não respondeu');
        return;
      case 'logs': {
        const f = join(LOG_DIR, 'daemon.log');
        spawnSync('/usr/bin/tail', ['-n', '100', '-f', f], { stdio: 'inherit' });
        return;
      }
      case 'status':
      default: {
        const r = launchctl('print', `${domain}/${LAUNCH_AGENT_LABEL}`);
        const installed = existsSync(LAUNCH_AGENT_PATH);
        const state = r.stdout.match(/state = (\w+)/)?.[1] ?? 'não carregado';
        const pid = r.stdout.match(/pid = (\d+)/)?.[1];
        console.log(`LaunchAgent: ${installed ? 'instalado' : 'não instalado'} (${state}${pid ? `, pid ${pid}` : ''})`);
        try { const h = await (await fetch(base + '/health')).json() as any; console.log(`API: ok v${h.version}, uptime ${h.uptimeSec}s`); }
        catch { console.log('API: offline'); }
      }
    }
  },

  async export([dir]) {
    const r = await api('POST', '/workspace/export', { dir: dir ? resolve(dir) : WORKSPACE_DIR });
    console.log(`✓ exportado para ${r.dir}: ${r.flows} fluxos, ${r.skills} skills, ${r.integrations} integrações (sem segredos)`);
  },
  async import([dir]) {
    const r = await api('POST', '/workspace/import', { dir: dir ? resolve(dir) : WORKSPACE_DIR });
    console.log(`✓ importado de ${r.dir}: ${r.flows} fluxos, ${r.skills} skills, ${r.integrations} integrações`);
  },
  async flows() {
    const flows = await api('GET', '/flows');
    for (const f of flows) console.log(`${f.enabled ? '●' : '○'} ${f.id}  ${f.kind.padEnd(4)}  ${f.name}`);
  },
  async runs([flow]) {
    const runs = await api('GET', `/runs?limit=20${flow ? `&flowId=${flow}` : ''}`);
    for (const r of runs) console.log(`${r.createdAt.slice(0, 19)}  ${r.status.padEnd(9)}  ${r.flowName}${r.trigger?.catchUp ? '  (recuperada)' : ''}${r.error ? '  — ' + r.error : ''}`);
  },
  async run([idOrName, payload]) {
    if (!idOrName) throw new Error('uso: talos run <id|nome> [json]');
    const flows = await api('GET', '/flows');
    const f = flows.find((x: any) => x.id === idOrName || x.name.toLowerCase() === idOrName.toLowerCase());
    if (!f) throw new Error('fluxo não encontrado');
    const run = await api('POST', `/flows/${f.id}/run`, { payload: payload ? JSON.parse(payload) : {} });
    console.log(`▶ ${run.id} (${f.name})`);
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const r = await api('GET', `/runs/${run.id}`);
      if (['success', 'error', 'cancelled'].includes(r.status)) {
        for (const s of r.steps) console.log(`  ${s.status === 'success' ? '✓' : s.status === 'error' ? '✗' : '·'} ${s.nodeName}${s.error ? ' — ' + s.error : ''}`);
        console.log(`${r.status === 'success' ? '✓' : '✗'} ${r.status}`);
        if (r.output) console.log(JSON.stringify(r.output, null, 2).slice(0, 4000));
        process.exitCode = r.status === 'success' ? 0 : 1;
        return;
      }
    }
  },
  async doctor() {
    const check = (label: string, ok: boolean, info = '') => console.log(`${ok ? '✓' : '✗'} ${label}${info ? ' — ' + info : ''}`);
    check('Node >= 24', Number(process.versions.node.split('.')[0]) >= 24, process.version);
    for (const bin of ['claude', 'cursor-agent', 'grok', 'swift']) {
      const r = spawnSync('/usr/bin/which', [bin], { encoding: 'utf8', env: { ...process.env, PATH: richPath() } });
      check(bin, r.status === 0, r.stdout.trim());
    }
    try { await import('playwright' as string); check('playwright', true); } catch { check('playwright (opcional)', false, 'npm run browser:setup'); }
    await commands.service(['status']);
  },
  async note([sub, ...args]) {
    if (sub === 'add' || sub === 'capture') {
      const n = await api('POST', '/notes/capture', { text: args.join(' ') });
      console.log(`✓ adicionado em ${n.title}`);
    } else if (sub === 'new') {
      const [title, ...body] = args;
      const n = await api('POST', '/notes', { title, body: body.join(' ') || `# ${title}\n\n` });
      console.log(`✓ nota criada: ${n.title} (${n.id})`);
    } else if (sub === 'search') {
      for (const n of await api('GET', `/notes?q=${encodeURIComponent(args.join(' '))}`)) console.log(`• ${n.title}  ${n.id}\n  ${(n.snippet || n.preview).replace(/[«»]/g, '')}`);
    } else {
      for (const n of await api('GET', '/notes')) console.log(`• ${n.title}${n.openTasks ? `  (${n.openTasks} abertas)` : ''}  ${n.id}`);
    }
  },
  async task([sub, ...args]) {
    if (sub === 'add') {
      const { text, flags } = parseFlags(args);
      const r = await api('POST', '/tasks', { text, when: flags.at, due: flags.due });
      console.log(`✓ tarefa ${r.task.id} em ${r.note.title}${r.task.remindAt ? ` — lembrete ${new Date(r.task.remindAt).toLocaleString('pt-BR')}` : ''}`);
    } else if (sub === 'done') {
      const r = await api('POST', `/tasks/${args[0]}/toggle`, { done: true });
      console.log(`✓ ${r.task?.text ?? args[0]} concluída`);
    } else {
      await commands.tasks([sub ?? 'today']);
    }
  },
  async tasks([view = 'today']) {
    const list = await api('GET', `/tasks?view=${view}`);
    if (!list.length) return console.log('nada por aqui 🎉');
    let note = '';
    for (const t of list) {
      if (t.noteTitle !== note) { note = t.noteTitle; console.log(`\n${note}`); }
      console.log(`${'  '.repeat(t.depth + 1)}${t.done ? '☑' : '☐'} ${t.text}${t.remindAt ? `  ⏰ ${new Date(t.remindAt).toLocaleString('pt-BR')}` : ''}${t.due ? `  📅 ${t.due}` : ''}  ${t.id}`);
    }
  },
  async remind(args) {
    const { text, flags } = parseFlags(args);
    if (!text || !flags.at) throw new Error('uso: talos remind "texto" --at "amanhã 9h" [--repeat daily|weekly|monthly]');
    const r = await api('POST', '/reminders', { title: text, when: flags.at, repeat: flags.repeat });
    console.log(`✓ lembrete para ${new Date(r.remindAt).toLocaleString('pt-BR')}${r.repeat ? ` (repete: ${r.repeat})` : ''}`);
  },
  async reminders() {
    for (const r of await api('GET', '/reminders?status=active')) console.log(`• ${new Date(r.remindAt).toLocaleString('pt-BR')}  ${r.title}${r.repeat ? `  🔁 ${r.repeat}` : ''}  [${r.status}]`);
  },
  async brain([sub, dir]) {
    if (sub !== 'export' || !dir) throw new Error('uso: talos brain export <pasta>');
    const { exportVault } = await import('./brain/export.ts');
    const r = await exportVault(api, resolve(dir));
    console.log(`✓ ${r.notes} notas e ${r.attachments} anexos exportados para ${r.dir} (abra como vault no Obsidian)`);
  },
  async backup([sub, ...args]) {
    const b = await import('./backup.ts');
    if (sub === 'list') {
      for (const x of b.listBackups()) console.log(`• ${x.name}  [${x.label}]`);
      console.log(`(${b.BACKUPS_DIR})`);
      return;
    }
    if (sub === 'verify') {
      const dir = resolve(args[0] ?? '');
      const v = b.verifyBackup(dir);
      if (!v.ok) throw new Error(`backup com problemas:\n  ${v.problems.join('\n  ')}`);
      console.log(`✓ ${Object.keys(v.manifest.files).length} arquivos e ${Object.keys(v.manifest.tables).length} tabelas conferidos`);
      return;
    }
    const { flags } = parseFlags(sub ? [sub, ...args] : args);
    const r = b.createBackup({ label: flags.label || 'manual', outDir: flags.out ? resolve(flags.out) : undefined });
    const v = b.verifyBackup(r.dir);
    const diff = b.compareWithLive(r.dir);
    console.log(`✓ backup em ${r.dir}`);
    for (const [t, n] of Object.entries(r.tables)) console.log(`  ${t.padEnd(16)} ${n}`);
    console.log(`  ${r.notes} notas em Markdown · ${r.files} arquivos com sha256`);
    if (!v.ok) throw new Error(`verificação falhou:\n  ${v.problems.join('\n  ')}`);
    if (Object.keys(diff).length) console.log('⚠ o banco mudou durante o backup:', diff);
    else console.log('✓ contagens conferem com o banco vivo');
  },
  async migrate([target, ...args]) {
    if (target !== 'v2') throw new Error('uso: talos migrate v2 [--from <pasta-de-backup>] [--out talos-v2.db] [--force]');
    const { flags } = parseFlags(args.flatMap((a) => (a === '--force' ? ['--force', '1'] : [a])));
    const b = await import('./backup.ts');
    const { migrateV1toV2 } = await import('./migrate/v1-to-v2.ts');
    const { DATA_DIR } = await import('./paths.ts');
    const fromDir = flags.from ? resolve(flags.from) : b.listBackups().filter((x) => x.label === 'pre-v2').pop()?.dir;
    if (!fromDir) throw new Error('nenhum backup pre-v2 encontrado; rode: talos backup --label pre-v2');
    const v = b.verifyBackup(fromDir);
    if (!v.ok) throw new Error(`backup de origem com problemas:\n  ${v.problems.join('\n  ')}`);
    const out = flags.out ? resolve(flags.out) : join(DATA_DIR, 'talos-v2.db');
    try {
      const r = migrateV1toV2(join(fromDir, 'talos.db'), out, { force: !!flags.force });
      printMigration(r);
      console.log(`✓ v2 gravado em ${r.dest} (o banco v1 não foi alterado)`);
    } catch (e: any) {
      if (e.report) printMigration(e.report);
      throw e;
    }
  },
  async cutover([target, ...args]) {
    const { DB_V2_PATH, SCHEMA_MARKER, activeSchema } = await import('./paths.ts');
    const force = args.includes('--force');
    const wasRunning = existsSync(LAUNCH_AGENT_PATH);
    const stop = () => { if (wasRunning) launchctl('bootout', `${domain}/${LAUNCH_AGENT_LABEL}`); };
    const start = async () => { if (wasRunning) { launchctl('bootstrap', domain, LAUNCH_AGENT_PATH); console.log((await waitHealthy()) ? '✓ talosd rodando' : '⚠ talosd não respondeu'); } };
    if (target === 'v1') {
      if (activeSchema() === 1) { console.log('já está no v1'); return; }
      stop(); writeFileSync(SCHEMA_MARKER, '1');
      console.log('✓ voltou para o banco v1 (o que foi feito no v2 continua em talos-v2.db, mas não aparece no v1)');
      await start(); return;
    }
    if (target !== 'v2') throw new Error('uso: talos cutover v2 [--force] | talos cutover v1');
    if (activeSchema() === 2) { console.log('já está no v2'); return; }
    if (existsSync(DB_V2_PATH) && existsSync(SCHEMA_MARKER) && !force) {
      throw new Error(`${DB_V2_PATH} já existe de uma troca anterior e pode ter dados novos. Faça backup dele e use --force para recriar a partir do v1.`);
    }
    const b = await import('./backup.ts');
    const { migrateV1toV2 } = await import('./migrate/v1-to-v2.ts');
    stop();
    try {
      // Migrate from a fresh backup taken now (not the old snapshot), with the daemon stopped.
      const bk = b.createBackup({ label: 'pre-cutover' });
      console.log(`✓ backup do v1 em ${bk.dir}`);
      const r = migrateV1toV2(join(bk.dir, 'talos.db'), DB_V2_PATH, { force: true });
      printMigration(r);
      writeFileSync(SCHEMA_MARKER, '2');
      console.log(`✓ daemon agora usa ${DB_V2_PATH} (para voltar: talos cutover v1)`);
    } finally { await start(); }
  },
  async pair() {
    const r = await api('POST', '/v2/devices/pair');
    console.log(`Código de pareamento: ${r.code}  (válido até ${new Date(r.expiresAt).toLocaleTimeString('pt-BR')})`);
    console.log('Endereços do Mac:'); for (const u of r.urls) console.log(`  ${u}`);
    if (!r.urls.length) console.log('  (nenhum: instale o Tailscale ou ative a rede local com `talos remote lan on`)');
    console.log(`Link: ${r.link}`);
  },
  async devices([sub, id]) {
    if (sub === 'revoke' && id) { await api('DELETE', `/v2/devices/${id}`); console.log('✓ revogado'); return; }
    for (const d of await api('GET', '/v2/devices')) console.log(`• ${d.name} (${d.platform ?? '?'}) ${d.id}  visto ${d.last_seen_at ? new Date(d.last_seen_at).toLocaleString('pt-BR') : 'nunca'}${d.revoked_at ? '  [revogado]' : ''}`);
  },
  async remote([sub, val]) {
    if (sub === 'lan') { const r = await api('PUT', '/v2/remote', { lan: val === 'on' }); console.log(`rede local: ${r.lan ? 'ligada' : 'desligada'} (reinicie o daemon para o Bonjour)`); return; }
    if (sub === 'serve') { const r = await api('POST', '/v2/remote/tailscale-serve'); console.log(`✓ ${r.url}`); return; }
    const r = await api('GET', '/v2/remote');
    console.log(`porta ${r.port} · rede local ${r.lan ? 'ligada' : 'desligada'}`);
    console.log(`Tailscale: ${r.tailscale.installed ? (r.tailscale.running ? `ativo (${r.tailscale.dnsName ?? r.tailscale.ips.join(', ')})` : 'instalado, desconectado') : 'não instalado'}${r.tailscale.serve ? ` · HTTPS ${r.tailscale.serve}` : ''}`);
    for (const u of r.urls) console.log(`  ${u}`);
  },
  async calendar([sub, ...args]) {
    const { text, flags } = parseFlags(args.slice(1));
    const when = (s: string | null) => (s ? new Date(s).toLocaleString('pt-BR') : 'nunca');
    if (sub === 'sync') {
      const r = await api('POST', '/v2/calendars/sync');
      console.log(`✓ ${r.calendars} calendários · importados +${r.imported} ~${r.updated} -${r.deleted} · enviados +${r.exported.created} ~${r.exported.updated} -${r.exported.deleted}`);
      for (const e of r.errors) console.log(`  ⚠ ${e}`);
      return;
    }
    if (sub === 'apple') {
      if (args[0] !== 'access') throw new Error('uso: talos calendar apple access');
      const { requestAppleAccess, appleStatus } = await import('./v2/calendar/apple.ts');
      const before = await appleStatus();
      if (before.status === 'helper-missing') throw new Error('helper não compilado. Rode: bash scripts/build-calendar-helper.sh');
      if (before.status === 'fullAccess') console.log('✓ acesso ao Calendário já concedido');
      else if (before.status === 'denied' || before.status === 'restricted') {
        console.log('✗ acesso negado. Libere "Talos Calendário" em Ajustes do Sistema › Privacidade e Segurança › Calendários');
        spawnSync('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars']);
        return;
      } else {
        console.log('Abrindo o pedido de acesso do macOS… (responda na janela do sistema)');
        const r = await requestAppleAccess();
        console.log(r.granted ? '✓ acesso concedido' : `✗ acesso não concedido (${r.status}${r.error ? ': ' + r.error : ''})`);
        if (!r.granted) return;
      }
      try { await api('POST', '/v2/calendars/sync'); console.log('✓ sincronizado'); } catch { /* daemon offline: syncs on next start */ }
      return;
    }
    if (sub === 'google') {
      const action = args[0];
      if (action === 'setup') {
        const clientId = flags['client-id'], clientSecret = flags['client-secret'];
        if (!clientId || !clientSecret) throw new Error('uso: talos calendar google setup --client-id <id>.apps.googleusercontent.com --client-secret <segredo>');
        await api('POST', '/v2/calendars/google/config', { clientId, clientSecret });
        console.log('✓ credenciais do Google salvas no Keychain. Agora: talos calendar google connect');
        return;
      }
      if (action === 'connect') {
        const { url } = await api('POST', '/v2/calendars/google/connect', { loginHint: flags.email || text || undefined });
        console.log('Abrindo o navegador para autorizar o Google Agenda…');
        console.log(`  (se não abrir: ${url})`);
        spawnSync('/usr/bin/open', [url]);
        const end = Date.now() + 10 * 60_000;
        while (Date.now() < end) {
          await new Promise((r) => setTimeout(r, 1500));
          const p = (await api('GET', '/v2/calendars/status')).google.pendingConnect;
          if (p?.url !== url || p.state === 'waiting') continue;
          if (p.state === 'error') throw new Error(p.error);
          console.log(`✓ conectado: ${p.account} (sincronizando em segundo plano)`);
          return;
        }
        throw new Error('tempo esgotado esperando a autorização');
      }
      if (action === 'disconnect') {
        const account = args[1];
        if (!account) throw new Error('uso: talos calendar google disconnect <email>');
        await api('DELETE', `/v2/calendars/google/${encodeURIComponent(account)}`);
        console.log(`✓ ${account} desconectado (calendários e eventos dessa conta removidos do Talos)`);
        return;
      }
      throw new Error('uso: talos calendar google setup|connect|disconnect');
    }
    const s = await api('GET', '/v2/calendars/status');
    const apple: Record<string, string> = { fullAccess: 'acesso concedido', notDetermined: 'acesso ainda não pedido (talos calendar apple access)', denied: 'acesso negado (Ajustes › Privacidade › Calendários)', restricted: 'restrito', writeOnly: 'só escrita (precisa de acesso total)', 'helper-missing': 'helper não compilado (bash scripts/build-calendar-helper.sh)' };
    console.log(`Última sincronização: ${when(s.lastSyncAt)}${s.running ? ' (rodando agora)' : ''}${s.lastError ? `  ⚠ ${s.lastError}` : ''}`);
    console.log(`Apple: ${apple[s.apple.status] ?? s.apple.status}${s.apple.error ? `  ⚠ ${s.apple.error}` : ''}`);
    console.log(`Google: ${s.google.configured ? 'configurado' : 'não configurado (talos calendar google setup)'}`);
    for (const a of s.google.accounts) console.log(`  • ${a.account} [${a.status}] sincronizado ${when(a.lastSyncAt)}${a.error ? `  ⚠ ${a.error}` : ''}`);
    console.log('Calendários:');
    for (const c of s.calendars) console.log(`  ${c.enabled ? '●' : '○'} ${c.name}  (${c.source}${c.account ? ' · ' + c.account : ''}, ${c.events} eventos)${c.error ? `  ⚠ ${c.error}` : ''}  ${c.id}`);
    for (const e of s.eventErrors ?? []) console.log(`  ⚠ ${e.title ?? e.event_id}: ${e.last_error}`);
  },
  async restore([dir]) {
    if (!dir) throw new Error('uso: talos restore <pasta-do-backup>');
    const b = await import('./backup.ts');
    const wasRunning = existsSync(LAUNCH_AGENT_PATH);
    if (wasRunning) launchctl('bootout', `${domain}/${LAUNCH_AGENT_LABEL}`);
    try {
      const r = b.restoreBackup(resolve(dir));
      console.log(`✓ restaurado de ${r.restored}`);
      if (r.safety) console.log(`  (o banco anterior foi salvo em ${r.safety})`);
    } finally {
      if (wasRunning) { launchctl('bootstrap', domain, LAUNCH_AGENT_PATH); console.log((await waitHealthy()) ? '✓ talosd rodando' : '⚠ talosd não respondeu'); }
    }
  },
  help() {
    console.log(`talos — automações locais

  talos service install|uninstall|restart|status|logs   gerencia o daemon (launchd)
  talos start                                          roda o daemon em primeiro plano
  talos flows | runs [flowId] | run <id|nome> [json]
  talos export [pasta] | import [pasta]                 workspace versionável (padrão: ${WORKSPACE_DIR})
  talos note [add <texto> | new <título> [corpo] | search <termo>]   notas (add = captura na Inbox)
  talos task add <texto> [--at "amanhã 9h"] [--due 2026-12-20] | done <id>
  talos tasks [today|overdue|upcoming|open|done|all]
  talos remind <texto> --at "sex 17h" [--repeat weekly]  |  talos reminders
  talos brain export <pasta>                            exporta como vault do Obsidian
  talos backup [--label nome] [--out pasta] | backup list | backup verify <pasta>
  talos migrate v2 [--from <backup>] [--out <db>] [--force]  converte o v1 para o schema v2
  talos cutover v2 | v1                                  troca o daemon para o banco v2 (backup + migração) ou volta
  talos pair | devices [revoke <id>]                     pareia um celular / lista aparelhos
  talos remote [lan on|off | serve]                      acesso dos aparelhos (Tailscale / rede local)
  talos calendar [status | sync | apple access | google setup --client-id X --client-secret Y | google connect | google disconnect <email>]
  talos restore <pasta-do-backup>                       restaura (salva o banco atual antes)
  talos doctor`);
  },
};

function printMigration(r: any) {
  console.log(`origem: ${r.source}`);
  console.log('tabela            v1 → v2');
  for (const [t, c] of Object.entries<any>(r.counts)) if (c.v2 || c.v1) console.log(`  ${t.padEnd(16)} ${String(c.v1 ?? '-').padStart(4)} → ${c.v2}`);
  console.log('listas:'); for (const l of r.mapping.lists) console.log(`  • ${l.name} (${l.tasks} tarefas)`);
  console.log('notas:'); for (const n of r.mapping.notes) console.log(`  • ${n.title}${n.folder ? ` [${n.folder}]` : ''} — ${n.blocks} blocos`);
  console.log('agentes:'); for (const a of r.mapping.agents) console.log(`  • ${a.name}`);
  console.log('fluxos:'); for (const f of r.mapping.flows) console.log(`  • ${f.name}`);
  console.log(`prompts: ${r.mapping.prompts}`);
  if (r.warnings.length) { console.log('avisos:'); for (const w of r.warnings) console.log(`  ⚠ ${w}`); }
}

function parseFlags(args: string[]): { text: string; flags: Record<string, string> } {
  const flags: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) { flags[args[i].slice(2)] = args[i + 1] ?? ''; i++; } else words.push(args[i]);
  }
  return { text: words.join(' ').trim(), flags };
}

const [cmd = 'help', ...rest] = process.argv.slice(2);
const fn = commands[cmd] ?? commands.help;
Promise.resolve(fn(rest)).catch((e) => { console.error(`✗ ${e.message}`); process.exit(1); });
