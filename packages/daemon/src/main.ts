// talosd — the Talos background daemon (started by launchd at login, kept alive).
import { existsSync } from 'node:fs';
import { ensureDirs, getToken, DB_PATH, WORKSPACE_DIR } from './paths.ts';
import { openDb } from './db.ts';
import { Store } from './store.ts';
import { Engine, summarize } from './engine/engine.ts';
import { TriggerManager } from './triggers/manager.ts';
import { Api } from './api.ts';
import { bus } from './events.ts';
import { log } from './log.ts';
import { osNotify } from './notify.ts';
import { importFromDir } from './exporter.ts';
import { detectIntegrations } from './integrations/index.ts';
import { ChatService } from './chat.ts';
import { BrainStore } from './brain/store.ts';
import { ReminderService } from './brain/reminders.ts';
import { autoBackupIfDue } from './backup.ts';

async function main() {
  ensureDirs();
  const token = getToken();
  const db = openDb(DB_PATH);
  const store = new Store(db);
  const brain = new BrainStore(db, { defaultTime: () => store.getSetting('brain.defaultTime', '09:00') });
  const reminders = new ReminderService(brain, store);
  log.info(`talosd iniciando (pid ${process.pid}, db ${DB_PATH})`);

  // First run on a fresh machine: import the versioned workspace/ and detect agent CLIs.
  if (store.listFlows().length === 0 && !store.getSetting('workspaceImported', false) && existsSync(WORKSPACE_DIR)) {
    const r = importFromDir(store, WORKSPACE_DIR);
    store.setSetting('workspaceImported', true);
    log.info(`workspace importado de ${WORKSPACE_DIR}`, r);
  }
  if (!store.getSetting('integrationsDetected', false)) {
    const created = await detectIntegrations(store).catch(() => []);
    store.setSetting('integrationsDetected', true);
    if (created.length) log.info(`integrações detectadas: ${created.map((c) => c.name).join(', ')}`);
  }

  const engine = new Engine(store);
  engine.brain = brain;
  const triggers = new TriggerManager(store, engine);
  const chats = new ChatService(store);
  const api = new Api(store, engine, triggers, token, chats, { store: brain, reminders });

  // Fallback notifications when the Mac app isn't connected.
  bus.subscribe((e) => {
    if (api.clientCount() > 0) return;
    if (e.type === 'notify') osNotify(e.title, e.message, e.sound);
    if (e.type === 'approval.requested' && e.approval.kind !== 'result') osNotify(e.approval.title, 'Aguardando você — abra o Talos', true);
    if (e.type === 'approval.requested' && e.approval.kind === 'result') osNotify(e.approval.title, summarize(e.approval.message));
  });

  await api.listen();
  await api.applyNetwork();
  engine.recoverOnBoot();
  triggers.start();
  reminders.start();
  // Daily automatic backup (checked hourly; skips if one was taken in the last 20h).
  const backupTick = () => {
    try { const r = autoBackupIfDue(); if (r) log.info(`backup automático em ${r.dir}`, r.tables); }
    catch (e) { log.error('backup automático falhou', e); }
  };
  setTimeout(backupTick, 60_000).unref();
  const backupTimer = setInterval(backupTick, 3600_000);
  backupTimer.unref();
  log.info('talosd pronto');

  const shutdown = (sig: string) => {
    log.info(`recebido ${sig}, encerrando`);
    triggers.stop();
    reminders.stop();
    clearInterval(backupTimer);
    api.close();
    setTimeout(() => process.exit(0), 300).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
  process.on('uncaughtException', (e) => log.error('uncaughtException', e));
}

main().catch((e) => {
  log.error('falha fatal ao iniciar', e);
  process.exit(1);
});
