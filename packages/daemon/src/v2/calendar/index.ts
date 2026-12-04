// Wires calendar sync together: providers (Apple helper, Google accounts), the sync service and
// status/connect operations used by the routes and the CLI.
import type { DataRepo } from '../repo.ts';
import { log } from '../../log.ts';
import { getSecret, setSecret, deleteSecret } from '../../keychain.ts';
import { CalendarService, type CalendarReport } from './service.ts';
import { AppleProvider, appleStatus, defaultRunner, requestAppleAccess, type HelperRunner } from './apple.ts';
import { GoogleAuth, GoogleProvider, type Fetch, type SecretStore } from './google.ts';
import type { CalendarProvider } from './types.ts';

export { CalendarService, LOCAL_CALENDAR_ID } from './service.ts';

const keychain: SecretStore = { get: getSecret, set: setSecret, delete: deleteSecret };

interface PendingConnect { url: string; startedAt: string; state: 'waiting' | 'done' | 'error'; account?: string; error?: string }

export class CalendarHub {
  readonly repo: DataRepo;
  readonly service: CalendarService;
  readonly auth: GoogleAuth;
  private runner: HelperRunner;
  private fetch: Fetch;
  private apple: Awaited<ReturnType<typeof appleStatus>> | null = null;
  pendingConnect: PendingConnect | null = null;

  constructor(repo: DataRepo, opts: { secrets?: SecretStore; fetch?: Fetch; appleRunner?: HelperRunner } = {}) {
    this.repo = repo;
    this.fetch = opts.fetch ?? fetch;
    this.runner = opts.appleRunner ?? defaultRunner();
    this.auth = new GoogleAuth(opts.secrets ?? keychain, this.fetch);
    this.service = new CalendarService(repo, { providers: () => this.providers(), onSynced: () => this.recordAccounts() });
    this.auth.onAuthError = (account, message) => this.service.state.upsertAccount('google', account, { status: 'error', last_error: message });
  }

  get state() { return this.service.state; }

  async providers(): Promise<CalendarProvider[]> {
    const out: CalendarProvider[] = [];
    this.apple = await appleStatus(this.runner);
    if (this.apple.status === 'fullAccess') out.push(new AppleProvider(this.runner));
    for (const a of this.state.accounts('google')) if (a.status !== 'error') out.push(new GoogleProvider(a.account, this.auth, { fetch: this.fetch }));
    return out;
  }

  start(intervalMs?: number) { this.service.start(intervalMs); }
  stop() { this.service.stop(); }

  sync(): Promise<CalendarReport> { return this.service.sync(); }

  private recordAccounts() {
    const now = new Date().toISOString();
    for (const a of this.state.accounts('google')) {
      if (a.status === 'error') continue;
      const err = this.service.providerErrors.get(`google:${a.account}`);
      this.state.upsertAccount('google', a.account, err ? { last_error: err } : { last_sync_at: now, last_error: null });
    }
  }
  /** Fire-and-forget sync (after connecting, enabling a calendar, …). */
  kick() { this.sync().catch((e) => log.warn('calendário: sync falhou', e?.message ?? e)); }

  calendars() {
    return this.repo.db.prepare(`SELECT c.id, c.source, c.account, c.external_id, c.name, c.color, c.enabled, c.is_default, c.updated_at,
        (SELECT count(*) FROM events e WHERE e.calendar_id = c.id AND e.deleted_at IS NULL) AS events
      FROM calendars c WHERE c.deleted_at IS NULL ORDER BY (c.source = 'local') DESC, c.source, c.account, c.name`).all();
  }

  async status() {
    const apple = this.apple ?? await appleStatus(this.runner);
    const remotes = new Map(this.state.remotes().map((r) => [r.calendar_id, r]));
    return {
      running: this.service.isRunning,
      lastSyncAt: this.service.lastSyncAt,
      lastError: this.service.lastError,
      lastReport: this.service.lastReport,
      apple: { status: apple.status, helper: apple.helper, error: apple.error ?? this.service.providerErrors.get('apple') ?? null },
      google: {
        configured: !!(await this.auth.client()),
        accounts: this.state.accounts('google').map((a) => ({ account: a.account, status: a.status, connectedAt: a.connected_at, lastSyncAt: a.last_sync_at, error: a.last_error })),
        pendingConnect: this.pendingConnect,
      },
      calendars: (this.calendars() as any[]).map((c) => ({ ...c, lastSyncAt: remotes.get(c.id)?.last_sync_at ?? null, error: remotes.get(c.id)?.last_error ?? null })),
      eventErrors: this.repo.db.prepare(`SELECT s.event_id, e.title, s.last_error FROM calendar_sync_state s LEFT JOIN events e ON e.id = s.event_id WHERE s.last_error IS NOT NULL LIMIT 50`).all(),
    };
  }

  async requestAppleAccess() {
    const r = await requestAppleAccess();
    this.apple = null;
    if (r.granted) this.kick();
    return r;
  }

  async connectGoogle(opts: { loginHint?: string } = {}) {
    const { url, done } = await this.auth.connect(opts);
    const p: PendingConnect = { url, startedAt: new Date().toISOString(), state: 'waiting' };
    this.pendingConnect = p;
    done.then(({ account }) => {
      this.state.upsertAccount('google', account, { status: 'connected', connected_at: new Date().toISOString(), last_error: null });
      Object.assign(p, { state: 'done', account });
      log.info(`calendário: Google conectado (${account})`);
      this.kick();
    }).catch((e) => { Object.assign(p, { state: 'error', error: String(e?.message ?? e) }); log.warn('calendário: conexão Google falhou', e?.message ?? e); });
    return { url };
  }

  async disconnectGoogle(account: string) {
    await this.auth.disconnect(account);
    for (const c of this.repo.db.prepare(`SELECT id FROM calendars WHERE source = 'google' AND account = ? AND deleted_at IS NULL`).all(account) as any[]) this.service.dropCalendar(c.id);
    this.state.deleteAccount('google', account);
  }
}

const hubs = new WeakMap<DataRepo, CalendarHub>();
/** One hub per database (shared by the routes and the daemon's start/stop). */
export function calendarHub(repo: DataRepo): CalendarHub {
  let h = hubs.get(repo);
  if (!h) { h = new CalendarHub(repo); hubs.set(repo, h); }
  return h;
}
