import { watch, type FSWatcher } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
import type { Store } from '../store.ts';
import { now } from '../store.ts';
import type { Engine } from '../engine/engine.ts';
import { bus } from '../events.ts';
import { log } from '../log.ts';
import type { Flow, FlowNode, Run } from '../types.ts';
import { computeDue, type CatchUpPolicy } from './schedule.ts';
import { POLLERS } from './pollers.ts';
import { expandHome } from '../nodes/system.ts';
import { isFullWake } from '../power.ts';

const TICK_MS = 15_000;
const WAKE_GAP_MS = 90_000;

function globToRegex(glob: string): RegExp {
  const esc = glob.split(',').map((g) => g.trim()).filter(Boolean)
    .map((g) => g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.'));
  return new RegExp(`^(${esc.join('|') || '.*'})$`, 'i');
}

export class TriggerManager {
  private watchers: FSWatcher[] = [];
  private tickTimer: NodeJS.Timeout | null = null;
  private lastTick = Date.now();
  private sleptMs = 0; // sleep not yet reported as a wake (we wait for a full wake)
  private darkLogged = false;
  private polling = new Set<string>();
  private lastSystemFire = new Map<string, number>();

  private store: Store; private engine: Engine;
  constructor(store: Store, engine: Engine) { this.store = store; this.engine = engine; }

  start() {
    this.sync();
    bus.subscribe((e) => {
      if (e.type === 'flows.changed') this.sync();
      if (e.type === 'run.finished') this.onRunFinished(e.run);
    });
    this.tickTimer = setInterval(() => this.tick().catch((err) => log.error('tick', err)), TICK_MS);
    this.tick().catch((err) => log.error('tick', err));
    this.detectBoot();
  }

  stop() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    for (const w of this.watchers) w.close();
    this.watchers = [];
  }

  private enabledTriggers(type?: string): { flow: Flow; node: FlowNode }[] {
    const out: { flow: Flow; node: FlowNode }[] = [];
    for (const flow of this.store.listFlows()) {
      if (!flow.enabled) continue;
      for (const node of flow.nodes) {
        if (node.disabled || !node.type.startsWith('trigger.')) continue;
        if (!type || node.type === type) out.push({ flow, node });
      }
    }
    return out;
  }

  private fire(flow: Flow, node: FlowNode, payload: any, extra: { catchUp?: boolean; scheduledFor?: string } = {}): Run {
    log.info(`gatilho ${node.type} → ${flow.name}${extra.catchUp ? ' (execução perdida)' : ''}`);
    this.store.setTriggerState(flow.id, node.id, { lastFiredAt: now() });
    bus.publish({ type: 'trigger.fired', flowId: flow.id, nodeId: node.id, catchUp: extra.catchUp });
    return this.engine.trigger(flow, { nodeId: node.id, type: node.type, payload, ...extra });
  }

  /** (Re)build watchers and make sure webhook keys exist. */
  sync() {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    for (const flow of this.store.listFlows()) {
      let dirty = false;
      for (const node of flow.nodes) {
        if (node.type === 'trigger.webhook' && !node.config?.key) {
          node.config = { ...(node.config ?? {}), key: randomBytes(12).toString('hex') };
          dirty = true;
        }
      }
      if (dirty) this.store.saveFlow(flow); // no event: avoids sync loops
    }
    for (const { flow, node } of this.enabledTriggers('trigger.file')) this.watchFolder(flow, node);
    // New schedule triggers start counting from now (no backfill on creation).
    for (const { flow, node } of this.enabledTriggers('trigger.schedule')) {
      if (!this.store.getTriggerState(flow.id, node.id).lastCheckedAt) this.store.setTriggerState(flow.id, node.id, { lastCheckedAt: now() });
    }
  }

  private watchFolder(flow: Flow, node: FlowNode) {
    const c = node.config ?? {};
    if (!c.path) return;
    const dir = expandHome(String(c.path));
    const re = globToRegex(c.pattern || '*');
    const debounce = Number(c.debounceMs) || 1500;
    const pending = new Map<string, NodeJS.Timeout>();
    try {
      const w = watch(dir, { recursive: !!c.recursive }, (eventType, filename) => {
        if (!filename) return;
        const name = String(filename);
        const base = name.split('/').pop()!;
        if (base.startsWith('.') || !re.test(base)) return;
        const full = join(dir, name);
        clearTimeout(pending.get(full));
        pending.set(full, setTimeout(async () => {
          pending.delete(full);
          const { stat } = await import('node:fs/promises');
          const s = await stat(full).catch(() => null);
          const kind = !s ? 'unlink' : eventType === 'rename' ? 'add' : 'change';
          const want = c.events || 'add';
          if (want !== 'all' && want !== kind) return;
          const fresh = this.store.getFlow(flow.id);
          if (!fresh?.enabled) return;
          this.fire(fresh, node, { event: kind, path: full, name: base, dir, size: s?.size ?? 0 });
        }, debounce));
      });
      w.on('error', (e) => log.warn(`watch ${dir}`, e.message));
      this.watchers.push(w);
    } catch (e: any) {
      log.warn(`não foi possível observar ${dir}: ${e.message}`);
    }
  }

  private async tick() {
    const nowMs = Date.now();
    const gap = nowMs - this.lastTick;
    this.lastTick = nowMs;
    if (gap > WAKE_GAP_MS) this.sleptMs += gap;
    // During a dark wake (lid closed / maintenance wake) the Mac sleeps again within seconds: don't
    // start anything. Schedules stay unchecked, so what came due is caught up on the next full wake.
    if (!(await isFullWake())) {
      if (!this.darkLogged) { log.info('Mac em suspensão (dark wake) — agendamentos adiados até acordar de verdade'); this.darkLogged = true; }
      return;
    }
    this.darkLogged = false;
    if (this.sleptMs > 0) {
      const slept = Math.round(this.sleptMs / 1000);
      this.sleptMs = 0;
      log.info(`Mac acordou (dormiu ~${slept}s)`);
      this.handleSystemEvent('wake', { sleptSeconds: slept });
    }
    this.checkSchedules(new Date(Date.now()));
    await this.checkPolls(nowMs);
  }

  /** Schedules + catch-up of runs missed while the Mac was off or asleep. */
  checkSchedules(at: Date) {
    for (const { flow, node } of this.enabledTriggers('trigger.schedule')) {
      const c = node.config ?? {};
      if (!c.cron) continue;
      const st = this.store.getTriggerState(flow.id, node.id);
      const last = st.lastCheckedAt ? new Date(st.lastCheckedAt) : at;
      let due;
      try {
        due = computeDue(String(c.cron), c.timezone, last, at, (c.catchUp || 'run_once') as CatchUpPolicy, Number(c.catchUpWindowHours ?? 24));
      } catch (e: any) {
        log.warn(`cron inválido em ${flow.name}: ${e.message}`);
        continue;
      }
      this.store.setTriggerState(flow.id, node.id, { lastCheckedAt: at.toISOString() });
      for (const d of due) {
        this.fire(flow, node, { scheduledFor: d.at.toISOString(), firedAt: at.toISOString(), catchUp: d.catchUp }, { catchUp: d.catchUp, scheduledFor: d.at.toISOString() });
      }
    }
  }

  private async checkPolls(nowMs: number) {
    for (const { flow, node } of this.enabledTriggers()) {
      const poller = POLLERS[node.type];
      if (!poller) continue;
      const key = `${flow.id}:${node.id}`;
      if (this.polling.has(key)) continue;
      const st = this.store.getTriggerState(flow.id, node.id);
      const interval = Math.max(1, Number(node.config?.intervalMin) || 5) * 60_000;
      if (st.lastCheckedAt && nowMs - new Date(st.lastCheckedAt).getTime() < interval) continue;
      this.polling.add(key);
      this.pollOnce(flow, node, poller, st.state).finally(() => this.polling.delete(key));
    }
  }

  async pollOnce(flow: Flow, node: FlowNode, poller: (typeof POLLERS)[string], state: any) {
    try {
      const res = await poller(this.store, node.config ?? {}, state ?? {});
      const seen: string[] = state?.seen ?? [];
      const seenSet = new Set(seen);
      const fresh = res.items.filter((i) => !seenSet.has(i.key));
      const primed = !!state?.primed;
      const changedMode = node.type === 'trigger.poll' && node.config?.mode === 'changed';
      const nextSeen = changedMode ? res.items.map((i) => i.key) : [...fresh.map((i) => i.key), ...seen].slice(0, 1000);
      this.store.setTriggerState(flow.id, node.id, {
        lastCheckedAt: now(), state: { ...(res.state ?? {}), seen: nextSeen, primed: true, lastError: null },
      });
      if (!primed) { log.info(`polling ${node.type} de ${flow.name} preparado (${res.items.length} itens existentes ignorados)`); return; }
      for (const item of fresh.reverse().slice(-10)) this.fire(flow, node, item.payload);
    } catch (e: any) {
      log.warn(`polling ${node.type} em ${flow.name}: ${e.message}`);
      this.store.setTriggerState(flow.id, node.id, { lastCheckedAt: now(), state: { ...(state ?? {}), lastError: e.message } });
    }
  }

  /** Webhook entry point (called by the API). */
  handleWebhook(flowId: string, nodeId: string, key: string | null, payload: any): { run?: Run; error?: string; status: number; wait?: boolean } {
    const flow = this.store.getFlow(flowId);
    const node = flow?.nodes.find((n) => n.id === nodeId && n.type === 'trigger.webhook');
    if (!flow || !node) return { status: 404, error: 'Webhook não encontrado' };
    if (!flow.enabled || node.disabled) return { status: 409, error: 'Fluxo desativado' };
    if (node.config?.key && !safeEqual(String(node.config.key), key ?? '')) return { status: 401, error: 'Chave inválida' };
    const run = this.fire(flow, node, payload);
    return { status: 202, run, wait: node.config?.respond === 'wait' };
  }

  /** System events come from the daemon itself (startup/wake) and from the Mac app (unlock, apps, network). */
  handleSystemEvent(event: string, data: any = {}): Run[] {
    const runs: Run[] = [];
    for (const { flow, node } of this.enabledTriggers('trigger.system')) {
      const c = node.config ?? {};
      if (c.event !== event) continue;
      if ((event === 'app_launched' || event === 'app_quit') && c.app && String(data.app ?? '').toLowerCase() !== String(c.app).toLowerCase()) continue;
      const k = `${flow.id}:${node.id}`;
      const cooldown = Math.max(Number(c.cooldownMin) || 0, event === 'wake' ? 2 : 0) * 60_000;
      const last = this.lastSystemFire.get(k) ?? 0;
      if (cooldown && Date.now() - last < cooldown) continue;
      this.lastSystemFire.set(k, Date.now());
      runs.push(this.fire(flow, node, { event, ...data, at: now() }));
    }
    return runs;
  }

  private detectBoot() {
    const bootTime = Date.now() - uptime() * 1000;
    const lastBoot = this.store.getSetting<number>('lastBootTime', 0);
    if (Math.abs(bootTime - lastBoot) > 120_000) {
      this.store.setSetting('lastBootTime', bootTime);
      log.info(`novo boot detectado (${new Date(bootTime).toISOString()})`);
      // Small delay so the network and the app are up.
      setTimeout(() => this.handleSystemEvent('startup', { bootedAt: new Date(bootTime).toISOString() }), 20_000).unref();
    }
  }

  private onRunFinished(run: Run) {
    for (const { flow, node } of this.enabledTriggers('trigger.flow')) {
      const c = node.config ?? {};
      if (c.flowId !== run.flowId || flow.id === run.flowId) continue;
      const on = c.on || 'success';
      if (on !== 'any' && on !== run.status) continue;
      if (!['success', 'error'].includes(run.status)) continue;
      this.fire(flow, node, { runId: run.id, flowId: run.flowId, flowName: run.flowName, status: run.status, output: run.output, error: run.error });
    }
  }
}
