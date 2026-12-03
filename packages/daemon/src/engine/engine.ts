import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Store } from '../store.ts';
import { now } from '../store.ts';
import { bus } from '../events.ts';
import { log } from '../log.ts';
import { render } from '../template.ts';
import { ARTIFACTS_DIR } from '../paths.ts';
import { getNodeDef, portsFor } from '../nodes/index.ts';
import type { HumanRequest, NodeServices } from '../nodes/types.ts';
import type { Approval, ApprovalKind, Flow, FlowEdge, FlowNode, Run, RunStep, TriggerInfo } from '../types.ts';
import { loadIntegration } from '../integrations/index.ts';
import { awakeTimeout, keepAwake } from '../power.ts';
import type { NoteReader } from '../nodes/types.ts';

interface Frame {
  iterPath: string;
  steps: Record<string, any>;   // node name/id -> output (prototype-chained per loop iteration)
  extra: Record<string, any>;   // item/index inside loops
}

interface RunCtx {
  run: Run;
  flow: Flow;
  controller: AbortController;
  completed: Map<string, RunStep>; // replay cache (durable resume)
  vars: Record<string, any>;
  lastOutput: any;
  pendingHuman: Set<string>;
}

interface Pending { resolve: (a: Approval) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }

class CancelledError extends Error {}

const SINK_TYPES = new Set(['human.notify', 'human.result', 'system.file', 'output.slack', 'output.email', 'system.open']);

const MAX_GLOBAL = Number(process.env.TALOS_MAX_CONCURRENCY ?? 4);

export class Engine {
  private queue: { runId: string; resume: boolean }[] = [];
  private active = new Map<string, RunCtx>();
  private human = new Map<string, Pending>();
  private waiters = new Map<string, ((r: Run) => void)[]>();

  private store: Store;
  /** Second brain, for the brain.* nodes (set by main.ts). */
  brain?: NoteReader;
  constructor(store: Store) { this.store = store; }

  // ------------------------------------------------------------------ public API

  /** Create a queued run for a flow. */
  trigger(flow: Flow, trigger: TriggerInfo): Run {
    const run = this.store.createRun({ flowId: flow.id, flowName: flow.name, status: 'queued', trigger });
    bus.publish({ type: 'run.queued', run });
    this.queue.push({ runId: run.id, resume: false });
    queueMicrotask(() => this.pump());
    return run;
  }

  /** Resolves when the run reaches a final state. */
  waitFor(runId: string): Promise<Run> {
    const r = this.store.getRun(runId);
    if (r && ['success', 'error', 'cancelled'].includes(r.status)) return Promise.resolve(r);
    return new Promise((resolve) => {
      const list = this.waiters.get(runId) ?? [];
      list.push(resolve);
      this.waiters.set(runId, list);
    });
  }

  cancel(runId: string): boolean {
    const idx = this.queue.findIndex((q) => q.runId === runId);
    if (idx >= 0) {
      this.queue.splice(idx, 1);
      this.finish(runId, 'cancelled', null, 'Cancelado');
      return true;
    }
    const rc = this.active.get(runId);
    if (rc) { rc.controller.abort(new CancelledError('Cancelado')); return true; }
    const run = this.store.getRun(runId);
    if (run && ['waiting', 'interrupted'].includes(run.status)) { this.finish(runId, 'cancelled', null, 'Cancelado'); return true; }
    return false;
  }

  retry(runId: string): Run | null {
    const old = this.store.getRun(runId);
    const flow = old && this.store.getFlow(old.flowId);
    if (!old || !flow) return null;
    return this.trigger(flow, { ...old.trigger, catchUp: false });
  }

  /** Resume a run from where it stopped (completed steps are replayed from the DB). */
  resume(runId: string) {
    this.store.updateRun(runId, { status: 'queued' });
    this.queue.push({ runId, resume: true });
    queueMicrotask(() => this.pump());
  }

  /** Called at daemon start: recover runs that were in flight when the Mac shut down / daemon died. */
  recoverOnBoot() {
    for (const run of this.store.runsWithStatus('queued', 'running', 'waiting', 'interrupted')) {
      const flow = this.store.getFlow(run.flowId);
      // Steps that were mid-flight can't be trusted: mark them interrupted.
      for (const s of this.store.listSteps(run.id)) {
        if (s.status === 'running') this.store.updateStep(s.id, { status: 'error', error: 'Interrompido (Mac desligado/daemon reiniciado)', finishedAt: now() });
      }
      if (run.status === 'queued') { this.queue.push({ runId: run.id, resume: false }); continue; }
      if (flow && flow.settings.resumeOnBoot) {
        log.info(`retomando execução interrompida ${run.id} (${run.flowName})`);
        this.resume(run.id);
      } else {
        this.store.updateRun(run.id, { status: 'interrupted', finishedAt: now(), error: 'Interrompido' });
      }
    }
    this.pump();
  }

  respond(approvalId: string, body: { approved?: boolean; values?: any; comment?: string; dismiss?: boolean }): Approval | null {
    const ap = this.store.getApproval(approvalId);
    if (!ap) return null;
    if (ap.status !== 'pending') return ap;
    let status: Approval['status'];
    if (ap.kind === 'approval') status = body.approved ? 'approved' : 'rejected';
    else if (ap.kind === 'form') status = body.dismiss ? 'dismissed' : 'submitted';
    else status = 'dismissed';
    const response = { approved: !!body.approved, values: body.values ?? {}, comment: body.comment ?? '' };
    this.store.respondApproval(ap.id, status, response);
    const updated = this.store.getApproval(ap.id)!;
    bus.publish({ type: 'approval.resolved', approval: updated });
    const pending = this.human.get(ap.id);
    if (pending) {
      if (pending.timer) clearTimeout(pending.timer);
      this.human.delete(ap.id);
      pending.resolve(updated);
    } else if (ap.kind !== 'result') {
      // Daemon restarted while waiting: resume the run, the human node will pick up this answer.
      const run = this.store.getRun(ap.runId);
      if (run && (run.status === 'waiting' || run.status === 'interrupted')) this.resume(run.id);
    }
    return updated;
  }

  activeRunIds() { return [...this.active.keys()]; }

  // ------------------------------------------------------------------ scheduling

  private runningCount(flowId?: string) {
    let n = 0;
    for (const rc of this.active.values()) {
      if (rc.pendingHuman.size > 0) continue; // waiting runs don't block others
      if (!flowId || rc.flow.id === flowId) n++;
    }
    return n;
  }

  private pump() {
    for (let i = 0; i < this.queue.length; i++) {
      if (this.runningCount() >= MAX_GLOBAL) return;
      const item = this.queue[i];
      const run = this.store.getRun(item.runId);
      const flow = run && this.store.getFlow(run.flowId);
      if (!run || !flow) { this.queue.splice(i--, 1); continue; }
      if (this.runningCount(flow.id) >= Math.max(1, flow.settings.concurrency)) continue;
      this.queue.splice(i--, 1);
      this.execute(run, flow, item.resume).catch((e) => log.error('engine crash', e));
    }
  }

  private finish(runId: string, status: Run['status'], output: any, error: string | null) {
    this.store.updateRun(runId, { status, output, error, finishedAt: now() });
    const run = this.store.getRun(runId)!;
    bus.publish({ type: 'run.finished', run });
    for (const w of this.waiters.get(runId) ?? []) w(run);
    this.waiters.delete(runId);
    return run;
  }

  // ------------------------------------------------------------------ execution

  private async execute(run: Run, flow: Flow, resume: boolean) {
    const rc: RunCtx = {
      run, flow, controller: new AbortController(),
      completed: resume ? this.store.completedSteps(run.id) : new Map(),
      vars: {}, lastOutput: null, pendingHuman: new Set(),
    };
    this.active.set(run.id, rc);
    this.store.updateRun(run.id, { status: 'running', startedAt: run.startedAt ?? now() });
    rc.run = this.store.getRun(run.id)!;
    bus.publish({ type: 'run.started', run: rc.run });

    let finalRun: Run;
    try {
      const { entry, graphFlow } = this.entryFor(flow, run.trigger);
      rc.flow = graphFlow;
      const frame: Frame = { iterPath: '', steps: {}, extra: {} };
      const triggerOutput = run.trigger.payload ?? {};
      if (entry.id !== '__start') {
        this.recordInstantStep(rc, entry, entry.id, triggerOutput, triggerOutput);
        frame.steps[entry.name] = triggerOutput; frame.steps[entry.id] = triggerOutput;
      }
      await this.runGraph(rc, entry, firstPortOf(entry), triggerOutput, frame);
      finalRun = this.finish(run.id, 'success', rc.lastOutput, null);
    } catch (e: any) {
      const cancelled = e instanceof CancelledError || rc.controller.signal.reason instanceof CancelledError;
      finalRun = this.finish(run.id, cancelled ? 'cancelled' : 'error', rc.lastOutput, cancelled ? 'Cancelado' : (e?.message ?? String(e)));
    } finally {
      for (const id of rc.pendingHuman) {
        const p = this.human.get(id);
        if (p?.timer) clearTimeout(p.timer);
        this.human.delete(id);
      }
      this.active.delete(run.id);
      queueMicrotask(() => this.pump());
    }

    const notifyOn = flow.settings.notifyOn;
    if (finalRun.status === 'error' && notifyOn !== 'never') {
      bus.publish({ type: 'notify', title: `Falhou: ${flow.name}`, message: finalRun.error ?? 'Erro', runId: run.id, flowId: flow.id, sound: true });
    } else if (finalRun.status === 'success' && notifyOn === 'always') {
      bus.publish({ type: 'notify', title: `Concluído: ${flow.name}`, message: summarize(finalRun.output), runId: run.id, flowId: flow.id });
    }
  }

  /** Pick the entry node. Without a trigger node we start from a virtual node wired to every root. */
  private entryFor(flow: Flow, trigger: TriggerInfo): { entry: FlowNode; graphFlow: Flow } {
    const byId = new Map(flow.nodes.map((n) => [n.id, n]));
    let entry = trigger.nodeId ? byId.get(trigger.nodeId) : undefined;
    if (!entry && trigger.type === 'manual') {
      entry = flow.nodes.find((n) => n.type === 'trigger.manual') ?? flow.nodes.find((n) => n.type.startsWith('trigger.'));
    }
    if (entry) return { entry, graphFlow: flow };
    const targets = new Set(flow.edges.map((e) => e.to));
    const roots = flow.nodes.filter((n) => !targets.has(n.id) && !n.type.startsWith('trigger.'));
    const start: FlowNode = { id: '__start', type: 'trigger.manual', name: 'Início', position: { x: 0, y: 0 }, config: {} };
    const edges: FlowEdge[] = roots.map((r) => ({ id: `__start-${r.id}`, from: '__start', fromPort: 'out', to: r.id }));
    return { entry: start, graphFlow: { ...flow, nodes: [start, ...flow.nodes], edges: [...flow.edges, ...edges] } };
  }

  /**
   * Dataflow execution of the sub-graph reachable from `entry` through `entryPorts`.
   * A node runs once all of its incoming edges are decided and at least one is active
   * (this makes If/Switch branches and Merge joins work). Nodes whose incoming edges are all
   * inactive are skipped and propagate the skip.
   */
  private async runGraph(rc: RunCtx, entry: FlowNode, entryPorts: string[], entryOutput: any, frame: Frame): Promise<any[]> {
    const { flow } = rc;
    const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
    const outgoing = new Map<string, FlowEdge[]>();
    for (const e of flow.edges) {
      if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
      (outgoing.get(e.from) ?? outgoing.set(e.from, []).get(e.from)!).push(e);
    }
    const follow = (n: FlowNode, e: FlowEdge) => {
      if (n.id === entry.id) return entryPorts.includes(e.fromPort);
      if (n.type === 'logic.loop') return e.fromPort !== 'each'; // loop bodies run inside the loop node
      return true;
    };

    // Reachable set (entry excluded as a target → no infinite cycles).
    const reach = new Set<string>();
    const usedEdges: FlowEdge[] = [];
    const stack = [entry.id];
    const seen = new Set<string>([entry.id]);
    while (stack.length) {
      const id = stack.pop()!;
      const n = nodes.get(id)!;
      for (const e of outgoing.get(id) ?? []) {
        if (!follow(n, e) || e.to === entry.id) continue;
        usedEdges.push(e);
        reach.add(e.to);
        if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
      }
    }
    const incoming = new Map<string, FlowEdge[]>();
    for (const e of usedEdges) (incoming.get(e.to) ?? incoming.set(e.to, []).get(e.to)!).push(e);

    const edgeState = new Map<string, boolean>(); // edge id -> active
    const outputs = new Map<string, any>();
    const state = new Map<string, 'pending' | 'running' | 'done' | 'skipped'>();
    for (const id of reach) state.set(id, 'pending');
    const terminals: any[] = [];
    const inflight = new Set<Promise<void>>();
    let failure: any = null;

    const decide = (fromId: string, ports: string[] | null) => {
      for (const e of usedEdges) if (e.from === fromId) edgeState.set(e.id, ports ? ports.includes(e.fromPort) : false);
    };

    const schedule = () => {
      for (const id of reach) {
        if (state.get(id) !== 'pending' || failure) continue;
        const inc = incoming.get(id) ?? [];
        if (!inc.every((e) => edgeState.has(e.id))) continue;
        const active = inc.filter((e) => edgeState.get(e.id));
        if (active.length === 0) {
          state.set(id, 'skipped');
          decide(id, null);
          continue; // loop again via recursion below
        }
        state.set(id, 'running');
        const node = nodes.get(id)!;
        const input = active.length === 1
          ? outputs.get(active[0].from)
          : Object.fromEntries(active.map((e) => [nodes.get(e.from)!.name, outputs.get(e.from)]));
        const p = this.executeNode(rc, node, input, frame)
          .then(({ output, ports }) => {
            outputs.set(id, output);
            state.set(id, 'done');
            decide(id, ports);
            const outs = usedEdges.filter((e) => e.from === id && edgeState.get(e.id));
            if (outs.length === 0) terminals.push(output);
          })
          .catch((err) => { failure = failure ?? err; })
          .finally(() => { inflight.delete(p); });
        inflight.add(p);
      }
    };

    outputs.set(entry.id, entryOutput);
    decide(entry.id, entryPorts);
    // Iterate until nothing is pending or running.
    for (;;) {
      let before;
      do { before = [...state.values()].filter((s) => s === 'pending').length; schedule(); }
      while (!failure && [...state.values()].filter((s) => s === 'pending').length < before);
      if (inflight.size === 0) break;
      await Promise.race(inflight);
      if (rc.controller.signal.aborted) {
        await Promise.allSettled(inflight);
        throw rc.controller.signal.reason ?? new CancelledError('Cancelado');
      }
    }
    if (failure) throw failure;
    return terminals;
  }

  private stepKeyFor(node: FlowNode, frame: Frame) { return frame.iterPath ? `${node.id}@${frame.iterPath}` : node.id; }

  private recordInstantStep(rc: RunCtx, node: FlowNode, stepKey: string, input: any, output: any) {
    if (rc.completed.has(stepKey)) return;
    const step = this.store.createStep({ runId: rc.run.id, nodeId: node.id, nodeName: node.name, nodeType: node.type, stepKey, status: 'success', input, attempt: 1 });
    this.store.updateStep(step.id, { output, finishedAt: now(), ports: firstPortOf(node) });
    bus.publish({ type: 'step.finished', runId: rc.run.id, step: { ...step, status: 'success', output } });
  }

  private async executeNode(rc: RunCtx, node: FlowNode, input: any, frame: Frame): Promise<{ output: any; ports: string[] }> {
    if (rc.controller.signal.aborted) throw rc.controller.signal.reason ?? new CancelledError('Cancelado');
    const def = getNodeDef(node.type);
    const stepKey = this.stepKeyFor(node, frame);
    const publishOutput = (output: any) => {
      frame.steps[node.name] = output; frame.steps[node.id] = output;
      // The run's result is the last meaningful output: destination nodes (notify, result window,
      // save file, Slack, e-mail) only deliver it, so they don't replace it.
      const sink = SINK_TYPES.has(node.type) && !(node.type === 'system.file' && ['read', 'list', undefined].includes(node.config?.operation));
      if (!sink || rc.lastOutput === null) rc.lastOutput = output;
    };

    // Durable resume: reuse outputs recorded before a restart.
    const cached = rc.completed.get(stepKey);
    if (cached && node.type !== 'logic.loop') {
      if (node.type === 'logic.set' && cached.output && typeof cached.output === 'object') Object.assign(rc.vars, cached.output);
      publishOutput(cached.output);
      return { output: cached.output, ports: cached.ports ?? firstPortOf(node) };
    }

    if (!def) throw new Error(`Tipo de nó desconhecido: ${node.type}`);
    if (node.disabled || def.category === 'trigger') {
      publishOutput(input);
      return { output: input, ports: [portsFor(def, node)[0] ?? 'out'] };
    }

    const scope = {
      trigger: rc.run.trigger.payload ?? {},
      input, steps: frame.steps, vars: rc.vars, env: process.env,
      run: { id: rc.run.id, flowId: rc.flow.id, flowName: rc.flow.name, startedAt: rc.run.startedAt },
      ...frame.extra,
    };
    const codeKeys = new Set(def.fields.filter((f) => f.type === 'code').map((f) => f.key));
    const config: Record<string, any> = {};
    for (const [k, v] of Object.entries(node.config ?? {})) config[k] = codeKeys.has(k) ? v : render(v, scope);

    const maxAttempts = 1 + Math.max(0, Number(node.config?.retryMax ?? rc.flow.settings.retry.max) || 0);
    const timeoutSec = Number(node.config?.timeoutSec ?? rc.flow.settings.timeoutSec) || 900;
    let lastErr: any;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const step = this.store.createStep({ runId: rc.run.id, nodeId: node.id, nodeName: node.name, nodeType: node.type, stepKey, status: 'running', input, attempt });
      bus.publish({ type: 'step.started', runId: rc.run.id, step });
      const signals = [rc.controller.signal];
      // Only awake time counts toward the timeout, and the Mac is kept from idle-sleeping while a
      // step works (not while it waits for a person — those nodes have no timeout).
      const timeout = def.noTimeout ? null : awakeTimeout(timeoutSec * 1000);
      if (timeout) { signals.push(timeout.signal); keepAwake.acquire(); }
      const signal = AbortSignal.any(signals);
      const logFn = (text: string) => {
        const t = text.endsWith('\n') ? text : text + '\n';
        this.store.appendStepLog(step.id, t);
        bus.publish({ type: 'step.log', runId: rc.run.id, stepId: step.id, nodeId: node.id, text: t });
      };
      try {
        let result: { output: any; ports?: string[] };
        if (node.type === 'logic.loop') {
          result = await this.runLoop(rc, node, config, frame, logFn);
        } else {
          result = await raceAbort(def.run!({
            run: rc.run, flow: rc.flow, node, stepKey, input, config, rawConfig: node.config ?? {}, scope,
            vars: rc.vars, signal, log: logFn, services: this.services(rc, node, stepKey, signal),
          }), signal);
        }
        const ports = result.ports ?? [portsFor(def, node)[0] ?? 'out'];
        this.store.updateStep(step.id, { status: 'success', output: result.output ?? null, ports, finishedAt: now() });
        bus.publish({ type: 'step.finished', runId: rc.run.id, step: { ...step, status: 'success', output: result.output, ports } });
        publishOutput(result.output);
        return { output: result.output, ports };
      } catch (err: any) {
        lastErr = signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' && !rc.controller.signal.aborted
          ? new Error(`Timeout após ${timeoutSec}s`) : err;
        const msg = lastErr?.message ?? String(lastErr);
        this.store.updateStep(step.id, { status: 'error', error: msg, finishedAt: now() });
        bus.publish({ type: 'step.finished', runId: rc.run.id, step: { ...step, status: 'error', error: msg } });
        if (rc.controller.signal.aborted) throw rc.controller.signal.reason ?? new CancelledError('Cancelado');
        if (attempt < maxAttempts) {
          const wait = (Number(rc.flow.settings.retry.backoffSec) || 5) * 1000 * 2 ** (attempt - 1);
          logFn(`Erro: ${msg}. Nova tentativa em ${Math.round(wait / 1000)}s…`);
          await sleep(wait, rc.controller.signal);
        }
      } finally {
        if (timeout) { timeout.dispose(); keepAwake.release(); }
      }
    }
    if (node.config?.continueOnError) {
      const output = { error: lastErr?.message ?? String(lastErr) };
      publishOutput(output);
      const ports = def.outputs.includes('error') ? ['error'] : [portsFor(def, node)[0] ?? 'out'];
      return { output, ports };
    }
    throw new Error(`${node.name}: ${lastErr?.message ?? lastErr}`);
  }

  private async runLoop(rc: RunCtx, node: FlowNode, config: Record<string, any>, frame: Frame, logFn: (t: string) => void) {
    let items: any = config.items;
    if (typeof items === 'string') {
      try { items = JSON.parse(items); } catch { items = items.split('\n').map((s: string) => s.trim()).filter(Boolean); }
    }
    if (typeof items === 'number') items = Array.from({ length: items }, (_, i) => i);
    if (items && !Array.isArray(items) && typeof items === 'object') items = Object.entries(items).map(([key, value]) => ({ key, value }));
    if (!Array.isArray(items)) throw new Error('Loop: "itens" precisa resolver para uma lista');
    const max = Number(config.maxItems) || 1000;
    if (items.length > max) throw new Error(`Loop: ${items.length} itens excede o limite de ${max}`);
    const parallel = Math.max(1, Number(config.parallel) || 1);
    logFn(`Iterando ${items.length} itens (paralelo: ${parallel})`);
    const results: any[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const i = next++;
        const sub: Frame = {
          iterPath: `${frame.iterPath ? frame.iterPath + '/' : ''}${node.id}:${i}`,
          steps: Object.create(frame.steps),
          extra: { ...frame.extra, item: items[i], index: i },
        };
        const terms = await this.runGraph(rc, node, ['each'], { item: items[i], index: i }, sub);
        results[i] = terms.length <= 1 ? terms[0] ?? null : terms;
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker));
    return { output: { items: results, count: items.length }, ports: ['done'] };
  }

  private services(rc: RunCtx, node: FlowNode, stepKey: string, signal: AbortSignal): NodeServices {
    return {
      requestHuman: (kind, req) => this.requestHuman(rc, node, stepKey, kind, req, signal),
      notify: (title, message, sound) => bus.publish({ type: 'notify', title, message, runId: rc.run.id, flowId: rc.flow.id, sound }),
      integration: (id, types) => loadIntegration(this.store, id, types),
      skill: (id) => (id ? this.store.getSkill(id) : null),
      brain: this.brain,
      artifactPath: (name) => {
        const dir = join(ARTIFACTS_DIR, rc.run.id);
        mkdirSync(dir, { recursive: true });
        return join(dir, name.replace(/[^\w.\-]/g, '_'));
      },
    };
  }

  private async requestHuman(rc: RunCtx, node: FlowNode, stepKey: string, kind: ApprovalKind, req: HumanRequest, signal: AbortSignal): Promise<Approval> {
    let ap = this.store.findApproval(rc.run.id, stepKey);
    if (ap && ap.status !== 'pending') return ap;
    if (!ap) {
      ap = this.store.createApproval({
        runId: rc.run.id, flowId: rc.flow.id, nodeId: node.id, stepKey, kind,
        title: req.title, message: req.message, fields: req.fields ?? [], expiresAt: req.expiresAt ?? null,
      });
    }
    bus.publish({ type: 'approval.requested', approval: ap });
    if (!req.blocking) return ap;

    rc.pendingHuman.add(ap.id);
    this.store.updateRun(rc.run.id, { status: 'waiting' });
    bus.publish({ type: 'run.updated', run: this.store.getRun(rc.run.id) });
    queueMicrotask(() => this.pump());
    const approval = ap;
    try {
      return await new Promise<Approval>((resolve, reject) => {
        const pending: Pending = { resolve, reject };
        if (approval.expiresAt) {
          const ms = Math.max(0, Math.min(new Date(approval.expiresAt).getTime() - Date.now(), 2 ** 31 - 1));
          pending.timer = setTimeout(() => {
            this.store.respondApproval(approval.id, 'expired', { approved: false, expired: true });
            this.human.delete(approval.id);
            const exp = this.store.getApproval(approval.id)!;
            bus.publish({ type: 'approval.resolved', approval: exp });
            resolve(exp);
          }, ms);
        }
        this.human.set(approval.id, pending);
        signal.addEventListener('abort', () => {
          if (pending.timer) clearTimeout(pending.timer);
          this.human.delete(approval.id);
          if (rc.controller.signal.aborted) this.store.respondApproval(approval.id, 'dismissed', { cancelled: true });
          reject(signal.reason ?? new CancelledError('Cancelado'));
        }, { once: true });
      });
    } finally {
      rc.pendingHuman.delete(approval.id);
      if (rc.pendingHuman.size === 0 && !rc.controller.signal.aborted) {
        this.store.updateRun(rc.run.id, { status: 'running' });
        bus.publish({ type: 'run.updated', run: this.store.getRun(rc.run.id) });
      }
    }
  }
}

// ------------------------------------------------------------------ helpers

function firstPortOf(node: FlowNode): string[] {
  const def = getNodeDef(node.type);
  return [def ? portsFor(def, node)[0] ?? 'out' : 'out'];
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then((v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}

export function summarize(v: any): string {
  if (v === null || v === undefined) return 'Sem saída';
  if (typeof v === 'string') return v.slice(0, 200);
  if (typeof v.text === 'string') return v.text.slice(0, 200);
  return JSON.stringify(v).slice(0, 200);
}
