import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Store } from './store.ts';
import type { Engine } from './engine/engine.ts';
import type { TriggerManager } from './triggers/manager.ts';
import { bus } from './events.ts';
import { log } from './log.ts';
import { nodeCatalog } from './nodes/index.ts';
import { samplePayload } from './nodes/triggers.ts';
import { INTEGRATION_TYPES, detectIntegrations, getIntegrationType, removeIntegration, testIntegration, writeSecret } from './integrations/index.ts';
import { exportBundle, exportToDir, importBundle, importFromDir } from './exporter.ts';
import { nextRuns, validateCron } from './triggers/schedule.ts';
import { HOST, PORT, WORKSPACE_DIR, DATA_DIR } from './paths.ts';
import { HOOKS_PORT, lanHostname, lanIp, RateLimiter } from './network.ts';
import type { Flow } from './types.ts';
import type { ChatService } from './chat.ts';
import type { BrainStore } from './brain/store.ts';
import type { ReminderService } from './brain/reminders.ts';
import { registerBrainRoutes } from './brain/routes.ts';
import type { Devices, Device } from './v2/devices.ts';

export type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; params: Record<string, string>; query: URLSearchParams; body: any; device: Device | null }) => Promise<any> | any;
/** remote: also served to paired devices on the remote listener. raw: the handler reads the request body itself. */
export interface RouteOpts { public?: boolean; remote?: boolean; raw?: boolean }
interface Route extends RouteOpts { method: string; pattern: RegExp; keys: string[]; handler: Handler }
type Mode = 'local' | 'lan' | 'remote';
export interface V2Context { devices: Devices; register: (add: (method: string, path: string, handler: Handler, opts?: RouteOpts) => void) => void; remoteAllowed: (addr: string | undefined) => boolean; remotePort: number }

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const VERSION = '0.1.0';

const DESKTOP_ORIGINS = /^(tauri:\/\/localhost|https?:\/\/tauri\.localhost|http:\/\/(localhost|127\.0\.0\.1):1420)$/;

export class Api {
  private routes: Route[] = [];
  private clients = new Set<WebSocket>();
  private server = createServer((req, res) => this.handle(req, res));
  /** LAN listener: serves ONLY /hooks and /health on 0.0.0.0 (the management API stays on 127.0.0.1). */
  private lanServer: ReturnType<typeof createServer> | null = null;
  private lanLimiter = new RateLimiter(120, 60_000);
  private lanName = lanHostname();
  private wss = new WebSocketServer({ noServer: true });
  /** Remote listener for paired phones (Tailscale / optional LAN); only routes marked `remote`. */
  private remoteServer: ReturnType<typeof createServer> | null = null;
  private remoteLimiter = new RateLimiter(600, 60_000);
  private pairLimiter = new RateLimiter(10, 60_000);
  private v2: V2Context | null = null;

  private store: Store; private engine: Engine; private triggers: TriggerManager; private token: string; private chats: ChatService;

  private remoteClients = new Set<WebSocket>();

  constructor(store: Store, engine: Engine, triggers: TriggerManager, token: string, chats: ChatService, brain?: { store: BrainStore; reminders: ReminderService } | null, v2?: V2Context) {
    this.store = store; this.engine = engine; this.triggers = triggers; this.token = token; this.chats = chats;
    this.registerRoutes();
    if (brain) registerBrainRoutes((m, p, h) => this.add(m, p, h), brain.store, store, brain.reminders);
    if (v2) { this.v2 = v2; v2.register((m, p, h, o) => this.add(m, p, h, o)); }
    this.server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head, 'local'));
    bus.subscribe((e) => {
      const msg = JSON.stringify(e);
      for (const ws of this.clients) if (ws.readyState === ws.OPEN) ws.send(msg);
      // Phones only get what they need to stay live: data changes, runs, approvals, chat and reminders.
      if (this.remoteClients.size && /^(data\.changed|run\.|approval\.|chat\.|reminder\.fired)/.test(e.type)) {
        for (const ws of this.remoteClients) if (ws.readyState === ws.OPEN) ws.send(msg);
      }
    });
    // Keep connections alive / detect dead clients.
    setInterval(() => { for (const ws of this.clients) ws.ping(); }, 30_000).unref();
  }

  private upgrade(req: IncomingMessage, socket: any, head: Buffer, mode: Mode) {
    const url = new URL(req.url ?? '/', 'http://x');
    const tok = url.searchParams.get('token') ?? bearer(req);
    const local = mode === 'local' && this.checkToken(tok);
    const device = !local && this.v2 ? this.v2.devices.authenticate(tok) : null;
    if (url.pathname !== '/events' || (!local && !device) || (mode === 'remote' && !this.v2?.remoteAllowed(req.socket.remoteAddress))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const set = local ? this.clients : this.remoteClients;
      set.add(ws);
      ws.on('close', () => set.delete(ws));
      ws.on('error', () => set.delete(ws));
      if (device) this.v2!.devices.touch(device.id);
      ws.send(JSON.stringify({ type: 'hello', version: VERSION }));
    });
  }

  clientCount() { return this.clients.size; }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(PORT, HOST, () => { log.info(`API em http://${HOST}:${PORT}`); resolve(); });
    });
  }

  close() {
    this.server.close(); this.lanServer?.close(); this.remoteServer?.close();
    for (const ws of [...this.clients, ...this.remoteClients]) ws.close();
  }

  /** Starts the listener used by paired devices (binds all interfaces; access is limited by source IP). */
  async listenRemote(): Promise<boolean> {
    if (!this.v2 || this.remoteServer) return !!this.remoteServer;
    const srv = createServer((req, res) => this.handle(req, res, 'remote'));
    srv.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head, 'remote'));
    return new Promise((resolve) => {
      srv.once('error', (e: any) => { log.warn(`porta ${this.v2!.remotePort} (dispositivos) indisponível: ${e.message}`); resolve(false); });
      srv.listen(this.v2!.remotePort, '::', () => { this.remoteServer = srv; log.info(`API para dispositivos na porta ${this.v2!.remotePort}`); resolve(true); });
    });
  }

  lanEnabled() { return this.store.getSetting('lanWebhooks', true); }

  /** Start/stop the LAN webhook listener according to the setting. */
  async applyNetwork(): Promise<void> {
    const want = this.lanEnabled();
    if (!want && this.lanServer) { this.lanServer.close(); this.lanServer = null; log.info('webhooks na rede local: desligado'); return; }
    if (want && !this.lanServer) {
      const srv = createServer((req, res) => this.handle(req, res, 'lan'));
      await new Promise<void>((resolve) => {
        srv.once('error', (e: any) => { log.warn(`não foi possível abrir a porta ${HOOKS_PORT} na rede: ${e.message}`); this.lanServer = null; resolve(); });
        srv.listen(HOOKS_PORT, '0.0.0.0', () => { this.lanServer = srv; log.info(`webhooks na rede local: http://${this.lanName}:${HOOKS_PORT}/hooks/…`); resolve(); });
      });
    }
  }

  networkInfo() {
    return { lanWebhooks: this.lanEnabled(), listening: !!this.lanServer, port: HOOKS_PORT, hostname: this.lanName, ip: lanIp() };
  }

  private checkToken(t: string | null) {
    if (!t) return false;
    const a = Buffer.from(t); const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private add(method: string, path: string, handler: Handler, opts: boolean | RouteOpts = false) {
    const keys: string[] = [];
    const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    const o: RouteOpts = typeof opts === 'boolean' ? { public: opts } : opts;
    this.routes.push({ method, pattern, keys, handler, ...o });
  }

  private async handle(req: IncomingMessage, res: ServerResponse, mode: Mode = 'local') {
    const lan = mode === 'lan';
    const url = new URL(req.url ?? '/', 'http://x');
    // The Tauri desktop app (and its Vite dev server) call the local API from a webview origin.
    const origin = req.headers.origin;
    if (mode === 'local' && origin && DESKTOP_ORIGINS.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    }
    const send = (status: number, body: any) => {
      const data = body === undefined ? '' : JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(data);
    };
    try {
      const route = this.routes.find((r) => {
        if (r.method !== req.method && !(r.method === 'ANY')) return false;
        return r.pattern.test(url.pathname);
      });
      if (!route) return send(404, { error: 'Rota não encontrada' });
      if (lan) {
        // The LAN listener exposes only webhooks and health, rate limited per client IP.
        if (!(url.pathname.startsWith('/hooks/') || url.pathname === '/health')) return send(404, { error: 'Rota não encontrada' });
        if (!this.lanLimiter.allow(req.socket.remoteAddress ?? '?')) return send(429, { error: 'Muitas requisições, tente em instantes' });
      }
      let device: Device | null = null;
      if (mode === 'remote') {
        // Paired devices only: allowed source networks, routes marked `remote`, device token.
        if (!this.v2?.remoteAllowed(req.socket.remoteAddress)) return send(403, { error: 'Rede não permitida' });
        if (!route.remote && url.pathname !== '/health') return send(404, { error: 'Rota não encontrada' });
        const limiter = route.public ? this.pairLimiter : this.remoteLimiter;
        if (!limiter.allow(req.socket.remoteAddress ?? '?')) return send(429, { error: 'Muitas requisições, tente em instantes' });
        if (!route.public) {
          device = this.v2.devices.authenticate(bearer(req));
          if (!device) return send(401, { error: 'Dispositivo não autorizado' });
        }
      } else if (!route.public && !this.checkToken(bearer(req))) {
        device = route.remote && this.v2 ? this.v2.devices.authenticate(bearer(req)) : null;
        if (!device) return send(401, { error: 'Token inválido' });
      }
      const m = url.pathname.match(route.pattern)!;
      const params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const body = route.raw ? undefined : await readBody(req);
      const result = await route.handler({ req, res, params, query: url.searchParams, body, device });
      if (result && typeof result === 'object' && '__stream' in result) {
        res.writeHead(200, { 'Content-Type': result.contentType ?? 'application/octet-stream', 'Content-Length': String(result.size), 'Cache-Control': 'no-store' });
        result.__stream.pipe(res);
        return;
      }
      if (result && typeof result === 'object' && '__status' in result) return send(result.__status, result.body);
      send(200, result ?? { ok: true });
    } catch (e: any) {
      const status = e instanceof HttpError || typeof e?.status === 'number' ? e.status : 500;
      if (status === 500) log.error(`${req.method} ${url.pathname}`, e);
      if (!res.headersSent) send(status, { error: e?.message ?? String(e), ...(e?.expected !== undefined ? { expected: e.expected } : {}) });
    }
  }

  private flowOr404(id: string): Flow {
    const f = this.store.getFlow(id);
    if (!f) throw new HttpError(404, 'Fluxo não encontrado');
    return f;
  }

  private webhookUrls(flow: Flow) {
    return flow.nodes.filter((n) => n.type === 'trigger.webhook').map((n) => ({
      nodeId: n.id, name: n.name, url: `http://${HOST}:${PORT}/hooks/${flow.id}/${n.id}?key=${n.config?.key ?? ''}`,
      lanUrl: this.lanServer ? `http://${this.lanName}:${HOOKS_PORT}/hooks/${flow.id}/${n.id}?key=${n.config?.key ?? ''}` : null,
      ipUrl: this.lanServer && lanIp() ? `http://${lanIp()}:${HOOKS_PORT}/hooks/${flow.id}/${n.id}?key=${n.config?.key ?? ''}` : null,
    }));
  }

  private registerRoutes() {
    const { store, engine, triggers } = this;

    // ---- meta ----
    this.add('GET', '/health', () => ({ ok: true, version: VERSION, pid: process.pid, uptimeSec: Math.round(process.uptime()), schema: this.v2 ? 2 : 1 }), { public: true, remote: true });
    this.add('GET', '/meta', () => ({
      version: VERSION, nodeTypes: nodeCatalog(), integrationTypes: INTEGRATION_TYPES.map(({ test, ...d }) => d),
      workspaceDir: WORKSPACE_DIR, dataDir: DATA_DIR, port: PORT, activeRuns: engine.activeRunIds(),
    }));
    this.add('GET', '/stats', () => ({ ...store.stats(), activeRuns: engine.activeRunIds().length }));
    this.add('GET', '/schedule/upcoming', () => {
      const out: { flowId: string; flowName: string; nodeName: string; at: string; cron: string }[] = [];
      for (const f of store.listFlows()) {
        if (!f.enabled) continue;
        for (const n of f.nodes) {
          if (n.type !== 'trigger.schedule' || n.disabled || !n.config?.cron) continue;
          const [at] = nextRuns(n.config.cron, n.config.timezone, 1);
          if (at) out.push({ flowId: f.id, flowName: f.name, nodeName: n.name, at, cron: n.config.cron });
        }
      }
      return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 10);
    });
    this.add('GET', '/stats/daily', ({ query }) => store.dailyStats(Number(query.get('days') ?? 14)));
    this.add('GET', '/settings/network', () => this.networkInfo());
    this.add('PUT', '/settings/network', async ({ body }) => {
      if (typeof body?.lanWebhooks === 'boolean') store.setSetting('lanWebhooks', body.lanWebhooks);
      await this.applyNetwork();
      return this.networkInfo();
    });
    this.add('POST', '/cron/preview', ({ body }) => ({ error: validateCron(body.cron, body.timezone), next: nextRuns(body.cron, body.timezone, 5) }));

    // ---- flows ----
    this.add('GET', '/flows', () => store.listFlows());
    this.add('POST', '/flows', ({ body }) => {
      if (!body?.name) throw new HttpError(400, 'Nome é obrigatório');
      const f = store.saveFlow(sanitizeFlow(body));
      bus.publish({ type: 'flows.changed' });
      return store.getFlow(f.id);
    });
    this.add('GET', '/flows/:id', ({ params }) => {
      const f = this.flowOr404(params.id);
      return { ...f, webhooks: this.webhookUrls(f) };
    });
    this.add('PUT', '/flows/:id', ({ params, body }) => {
      this.flowOr404(params.id);
      const f = store.saveFlow(sanitizeFlow({ ...body, id: params.id }));
      bus.publish({ type: 'flows.changed' });
      const saved = store.getFlow(f.id)!;
      return { ...saved, webhooks: this.webhookUrls(saved) };
    });
    this.add('PATCH', '/flows/:id', ({ params, body }) => {
      const f = this.flowOr404(params.id);
      const saved = store.saveFlow({ ...f, ...(body.enabled !== undefined ? { enabled: !!body.enabled } : {}), ...(body.name ? { name: body.name } : {}) });
      bus.publish({ type: 'flows.changed' });
      return saved;
    });
    this.add('DELETE', '/flows/:id', ({ params }) => { store.deleteFlow(params.id); bus.publish({ type: 'flows.changed' }); return { ok: true }; });
    this.add('POST', '/flows/:id/duplicate', ({ params }) => {
      const f = this.flowOr404(params.id);
      const copy = store.saveFlow({ ...f, id: undefined, name: `${f.name} (cópia)`, enabled: false, createdAt: undefined });
      bus.publish({ type: 'flows.changed' });
      return copy;
    });
    this.add('POST', '/flows/:id/run', ({ params, body }) => {
      const f = this.flowOr404(params.id);
      const node = body?.nodeId ? f.nodes.find((n) => n.id === body.nodeId) : undefined;
      if (body?.nodeId && !node) throw new HttpError(400, 'Gatilho não encontrado neste fluxo');
      // Works for any flow (enabled or paused) and any trigger: "Executar agora".
      const payload = body?.payload ?? (node ? samplePayload(node.type, node.config) : {});
      return engine.trigger(f, { nodeId: node?.id ?? null, type: node?.type ?? 'manual', payload, test: !!body?.test });
    });
    this.add('GET', '/flows/:id/test-info', ({ params }) => {
      const f = this.flowOr404(params.id);
      return f.nodes.filter((n) => n.type.startsWith('trigger.') && !n.disabled)
        .map((n) => ({ nodeId: n.id, name: n.name, type: n.type, sample: samplePayload(n.type, n.config) }));
    });
    this.add('GET', '/flows/:id/export', ({ params }) => exportBundle(store, [this.flowOr404(params.id).id]));

    // ---- export / import ----
    this.add('GET', '/export', () => exportBundle(store));
    this.add('POST', '/import', ({ body }) => {
      if (!body || body.talos !== 1) throw new HttpError(400, 'Arquivo inválido (esperado export do Talos)');
      const r = importBundle(store, body);
      bus.publish({ type: 'flows.changed' }); bus.publish({ type: 'skills.changed' }); bus.publish({ type: 'integrations.changed' });
      return r;
    });
    this.add('POST', '/workspace/export', ({ body }) => ({ dir: body?.dir || WORKSPACE_DIR, ...exportToDir(store, body?.dir || WORKSPACE_DIR) }));
    this.add('POST', '/workspace/import', ({ body }) => {
      const r = importFromDir(store, body?.dir || WORKSPACE_DIR);
      bus.publish({ type: 'flows.changed' }); bus.publish({ type: 'skills.changed' }); bus.publish({ type: 'integrations.changed' });
      return { dir: body?.dir || WORKSPACE_DIR, ...r };
    });

    // ---- runs ----
    this.add('GET', '/runs', ({ query }) => store.listRuns({ flowId: query.get('flowId') ?? undefined, status: query.get('status') ?? undefined, limit: Number(query.get('limit') ?? 100), unseen: query.get('unseen') === '1' }));
    this.add('POST', '/runs/seen-all', () => {
      const ids = store.markAllSeen();
      bus.publish({ type: 'runs.seen', ids });
      return { seen: ids.length };
    });
    this.add('GET', '/runs/:id', ({ params }) => {
      const run = store.getRun(params.id);
      if (!run) throw new HttpError(404, 'Execução não encontrada');
      return { ...run, steps: store.listSteps(run.id) };
    });
    this.add('PATCH', '/runs/:id', ({ params, body }) => {
      if (!store.getRun(params.id)) throw new HttpError(404, 'Execução não encontrada');
      if (body && 'editedResult' in body) {
        const v = body.editedResult;
        if (v !== null && typeof v !== 'string') throw new HttpError(400, 'editedResult deve ser texto ou null');
        store.setEditedResult(params.id, v);
      }
      const run = store.getRun(params.id)!;
      bus.publish({ type: 'run.updated', run });
      return { ...run, steps: store.listSteps(run.id) };
    });
    this.add('POST', '/runs/:id/seen', ({ params }) => {
      store.markSeen([params.id]);
      bus.publish({ type: 'runs.seen', ids: [params.id] });
      return { ok: true };
    });
    this.add('POST', '/runs/:id/cancel', ({ params }) => ({ ok: engine.cancel(params.id) }));
    this.add('POST', '/runs/:id/retry', ({ params }) => {
      const r = engine.retry(params.id);
      if (!r) throw new HttpError(404, 'Execução não encontrada');
      return r;
    });
    this.add('DELETE', '/runs', ({ query }) => ({ deleted: store.deleteRuns(query.get('flowId') ?? undefined) }));

    // ---- approvals / modals ----
    this.add('GET', '/approvals', ({ query }) => store.listApprovals(query.get('status') ?? undefined));
    this.add('GET', '/approvals/:id', ({ params }) => {
      const a = store.getApproval(params.id);
      if (!a) throw new HttpError(404, 'Não encontrado');
      return a;
    });
    this.add('POST', '/approvals/:id/respond', ({ params, body }) => {
      const a = engine.respond(params.id, body ?? {});
      if (!a) throw new HttpError(404, 'Não encontrado');
      return a;
    });

    // ---- integrations ----
    this.add('GET', '/integrations', () => store.listIntegrations());
    this.add('POST', '/integrations/detect', async () => {
      const created = await detectIntegrations(store);
      bus.publish({ type: 'integrations.changed' });
      return created;
    });
    this.add('POST', '/integrations', async ({ body }) => {
      const def = getIntegrationType(body?.type);
      if (!def) throw new HttpError(400, 'Tipo de integração desconhecido');
      const { secretValues, ...rest } = body;
      let it = store.saveIntegration({ type: def.type, name: rest.name || def.label, config: stripSecrets(rest.config ?? {}, def.fields) });
      for (const [k, v] of Object.entries(secretValues ?? {})) if (v) it = await writeSecret(store, it, k, String(v));
      it = await testIntegration(store, it.id);
      bus.publish({ type: 'integrations.changed' });
      return it;
    });
    this.add('PUT', '/integrations/:id', async ({ params, body }) => {
      const cur = store.getIntegration(params.id);
      if (!cur) throw new HttpError(404, 'Integração não encontrada');
      const def = getIntegrationType(cur.type)!;
      let it = store.saveIntegration({ ...cur, name: body.name ?? cur.name, config: stripSecrets(body.config ?? cur.config, def.fields) });
      for (const [k, v] of Object.entries(body.secretValues ?? {})) if (v !== undefined && v !== null) it = await writeSecret(store, it, k, String(v));
      it = await testIntegration(store, it.id);
      bus.publish({ type: 'integrations.changed' });
      return it;
    });
    this.add('POST', '/integrations/:id/test', async ({ params }) => {
      const it = await testIntegration(store, params.id);
      bus.publish({ type: 'integrations.changed' });
      return it;
    });
    this.add('DELETE', '/integrations/:id', async ({ params }) => {
      await removeIntegration(store, params.id);
      bus.publish({ type: 'integrations.changed' });
      return { ok: true };
    });

    // ---- skills ----
    this.add('GET', '/skills', () => store.listSkills());
    this.add('POST', '/skills', ({ body }) => { if (!body?.name) throw new HttpError(400, 'Nome é obrigatório'); const s = store.saveSkill(body); bus.publish({ type: 'skills.changed' }); return s; });
    this.add('PUT', '/skills/:id', ({ params, body }) => { const s = store.saveSkill({ ...body, id: params.id }); bus.publish({ type: 'skills.changed' }); return s; });
    this.add('DELETE', '/skills/:id', ({ params }) => { store.deleteSkill(params.id); bus.publish({ type: 'skills.changed' }); return { ok: true }; });

    // ---- chats ----
    const chats = this.chats;
    this.add('GET', '/chats', () => chats.list());
    this.add('POST', '/chats', ({ body }) => chats.create(body ?? {}));
    this.add('GET', '/chats/:id', ({ params }) => {
      const c = store.getChat(params.id);
      if (!c) throw new HttpError(404, 'Conversa não encontrada');
      return { ...c, running: chats.isRunning(c.id), messages: store.listMessages(c.id) };
    });
    this.add('PATCH', '/chats/:id', ({ params, body }) => chats.update(params.id, body ?? {}));
    this.add('DELETE', '/chats/:id', ({ params }) => { chats.remove(params.id); return { ok: true }; });
    this.add('POST', '/chats/:id/attachments', ({ params, body }) => chats.attach(params.id, body ?? {}));
    this.add('POST', '/chats/:id/messages', ({ params, body }) => chats.send(params.id, String(body?.text ?? ''), Array.isArray(body?.attachments) ? body.attachments : []));
    this.add('POST', '/chats/:id/stop', ({ params }) => { chats.stop(params.id); return { ok: true }; });
    this.add('POST', '/chats/:id/regenerate', ({ params }) => chats.regenerate(params.id));

    // ---- system events (from the Mac app) ----
    this.add('POST', '/system-events', ({ body }) => {
      if (!body?.event) throw new HttpError(400, 'event é obrigatório');
      const runs = triggers.handleSystemEvent(String(body.event), body.data ?? {});
      return { fired: runs.length };
    });

    // ---- webhooks (public, protected by per-trigger key) ----
    this.add('ANY', '/hooks/:flowId/:nodeId', async ({ req, params, query, body }) => {
      const key = query.get('key') ?? (req.headers['x-talos-key'] as string | undefined) ?? null;
      const q = Object.fromEntries([...query].filter(([k]) => k !== 'key'));
      // Body (JSON object) and query fields are also exposed at the top level, so {{trigger.url}}
      // works the same for a webhook and for "Executar agora"/manual runs.
      const flat = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const payload = { ...q, ...flat, body, query: q, headers: pickHeaders(req), method: req.method };
      const r = triggers.handleWebhook(params.flowId, params.nodeId, key, payload);
      if (r.error) return { __status: r.status, body: { error: r.error } };
      if (r.wait && r.run) {
        const done = await Promise.race([engine.waitFor(r.run.id), new Promise<null>((res) => setTimeout(() => res(null), 120_000))]);
        if (!done) return { __status: 202, body: { runId: r.run.id, status: 'running' } };
        return { __status: done.status === 'success' ? 200 : 500, body: { runId: done.id, status: done.status, output: done.output, error: done.error } };
      }
      return { __status: 202, body: { runId: r.run!.id, status: 'queued' } };
    }, true);
  }
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : null;
}

function pickHeaders(req: IncomingMessage) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (k !== 'authorization' && k !== 'cookie' && typeof v === 'string') out[k] = v;
  return out;
}

async function readBody(req: IncomingMessage): Promise<any> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 20 * 1024 * 1024) throw new HttpError(413, 'Body muito grande');
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return undefined;
  const ct = req.headers['content-type'] ?? '';
  if (ct.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
  try { return JSON.parse(text); } catch { return text; }
}

function stripSecrets(config: Record<string, any>, fields: { key: string; secret?: boolean }[]) {
  const out = { ...config };
  for (const f of fields) if (f.secret) delete out[f.key];
  return out;
}

function sanitizeFlow(body: any): Partial<Flow> & { name: string } {
  const nodes = Array.isArray(body.nodes) ? body.nodes : [];
  const ids = new Set<string>();
  for (const n of nodes) {
    if (!n.id || ids.has(n.id)) throw new HttpError(400, `Nó com id duplicado/ausente: ${n.id}`);
    ids.add(n.id);
    n.config ??= {}; n.position ??= { x: 0, y: 0 }; n.name ??= n.type;
  }
  const edges = (Array.isArray(body.edges) ? body.edges : []).filter((e: any) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  return {
    id: body.id, name: String(body.name), description: body.description, kind: body.kind === 'bot' ? 'bot' : 'flow',
    enabled: body.enabled, nodes, edges, settings: body.settings,
  };
}
