// talosd — the Talos background daemon (started by launchd at login, kept alive).
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { ensureDirs, getToken, DB_PATH, DB_V2_PATH, WORKSPACE_DIR, activeSchema } from './paths.ts';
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
import { openDbV2 } from './v2/db.ts';
import { DataRepo } from './v2/repo.ts';
import { StoreV2 } from './v2/store.ts';
import { BrainV2 } from './v2/brain.ts';
import { ReminderServiceV2 } from './v2/reminders.ts';
import { Devices } from './v2/devices.ts';
import { Transcriber } from './v2/transcribe.ts';
import { AudioSummaries } from './v2/audioSummary.ts';
import { registerV2Routes } from './v2/routes.ts';
import { Bonjour, REMOTE_PORT, remoteAllowed } from './v2/net.ts';
import { pruneAppliedMutations } from './v2/sync.ts';
import { calendarHub } from './v2/calendar/index.ts';

async function main() {
  ensureDirs();
  const token = getToken();
  const schema = activeSchema();
  const stops: (() => void)[] = [];

  let store: Store;
  let api: Api;
  let engine: Engine;
  let triggers: TriggerManager;
  let startServices: () => void;

  if (schema === 2) {
    const db = openDbV2(DB_V2_PATH);
    const repo = new DataRepo(db, 'mac');
    const s2 = new StoreV2(db, repo);
    store = s2;
    log.info(`talosd iniciando (pid ${process.pid}, schema v2, db ${DB_V2_PATH})`);
    const brain = new BrainV2(repo, { defaultTime: () => store.getSetting('brain.defaultTime', '09:00') });
    brain.ensureInbox();
    const reKeyed = repo.repairLongOrds();
    if (reKeyed) log.info(`ordem reparada em ${reKeyed} itens (chaves de ordenação gigantes)`);
    // Fresh install: a private, random ntfy topic (never a shared default).
    if (store.getSetting<any>('ntfy', null) === null) store.setSetting('ntfy', { enabled: true, server: 'https://ntfy.sh', topic: `talos-${randomBytes(9).toString('base64url')}`, priority: 4 });
    await firstRun(store);

    engine = new Engine(store);
    engine.brain = brain;
    triggers = new TriggerManager(store, engine);
    const chats = new ChatService(store);
    const devices = new Devices(db);
    const transcriber = new Transcriber(repo);
    const audioSummaries = new AudioSummaries(store, repo);
    transcriber.onTranscribed = () => audioSummaries.kick();
    const reminders = new ReminderServiceV2(brain, store);
    const bonjour = new Bonjour();
    const lanEnabled = () => store.getSetting('remote.lan', false);

    // Keep derived state in step with every change (from the Mac or a phone).
    bus.subscribe((e) => {
      if (e.type !== 'data.changed') return;
      if (e.table === 'agents' || e.table === 'flows') bus.publish({ type: 'flows.changed' });
      if (e.table === 'skills') bus.publish({ type: 'skills.changed' });
      if (['notes', 'blocks', 'tasks', 'events'].includes(e.table)) {
        try { brain.reindex(e.table, e.ids); } catch (err) { log.warn('reindex falhou', err); }
      }
    });

    api = new Api(store, engine, triggers, token, chats, null, {
      devices, remotePort: REMOTE_PORT,
      remoteAllowed: (addr) => remoteAllowed(addr, lanEnabled()),
      register: (add) => registerV2Routes(add, { repo, brain, devices, store, engine, transcriber, audioSummaries, lanEnabled, bus }),
    });
    startServices = () => {
      reminders.start(); stops.push(() => reminders.stop());
      transcriber.start(); stops.push(() => transcriber.stop());
      audioSummaries.start(); stops.push(() => audioSummaries.stop());
      const calendar = calendarHub(repo); calendar.start(); stops.push(() => calendar.stop());
      void api.listenRemote();
      if (lanEnabled()) { bonjour.start(); stops.push(() => bonjour.stop()); }
      const t = setInterval(() => pruneAppliedMutations(repo), 24 * 3600_000); t.unref();
    };
  } else {
    const db = openDb(DB_PATH);
    store = new Store(db);
    log.info(`talosd iniciando (pid ${process.pid}, schema v1, db ${DB_PATH})`);
    const brain = new BrainStore(db, { defaultTime: () => store.getSetting('brain.defaultTime', '09:00') });
    const reminders = new ReminderService(brain, store);
    await firstRun(store);
    engine = new Engine(store);
    engine.brain = brain;
    triggers = new TriggerManager(store, engine);
    const chats = new ChatService(store);
    api = new Api(store, engine, triggers, token, chats, { store: brain, reminders });
    startServices = () => { reminders.start(); stops.push(() => reminders.stop()); };
  }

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
  startServices();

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
    for (const s of stops) s();
    clearInterval(backupTimer);
    api.close();
    setTimeout(() => process.exit(0), 300).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
  process.on('uncaughtException', (e) => log.error('uncaughtException', e));
}

/** First run on a fresh machine: import the versioned workspace/ and detect agent CLIs. */
async function firstRun(store: Store) {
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
}

main().catch((e) => {
  log.error('falha fatal ao iniciar', e);
  process.exit(1);
});
