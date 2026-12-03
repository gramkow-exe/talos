// Store on top of the v2 schema. Same interface as the v1 Store, so the engine, triggers, chat and
// integrations keep working unchanged:
//  - agents and flows live in separate tables; `listFlows()` returns both (agents compiled to a graph
//    with kind 'bot'), and `saveFlow()` routes a 'bot' to `agents` when it has the agent shape;
//  - runs/approvals/trigger_state are keyed by `source_id` (agent or flow id);
//  - skills, chats and messages are synced tables, written through the DataRepo.
import type { DatabaseSync } from 'node:sqlite';
import { agentShape, compileAgent, type FlowNode } from '@talos/core';
import { Store, DEFAULT_SETTINGS, newId, now } from '../store.ts';
import type { Approval, Chat, ChatMessage, Flow, Run, Skill } from '../types.ts';
import type { DataRepo } from './repo.ts';

const p = (v: unknown) => (v === null || v === undefined ? null : JSON.parse(String(v)));
const ms = (hlc: string) => new Date(Number(String(hlc).split('-')[0]) || 0).toISOString();

export class StoreV2 extends Store {
  readonly repo: DataRepo;
  constructor(db: DatabaseSync, repo: DataRepo) { super(db); this.repo = repo; }

  // ---------- agents + flows ----------
  private agentToFlow(r: any): Flow {
    const triggers: FlowNode[] = p(r.triggers) ?? [];
    const outputs: FlowNode[] = p(r.outputs) ?? [];
    const g = compileAgent({ id: r.id, name: r.name, description: r.description, enabled: !!r.enabled, prompt: r.prompt, ai: p(r.ai), triggers, approval: p(r.approval), outputs, settings: p(r.settings) ?? {} });
    return {
      id: r.id, name: r.name, description: r.description, kind: 'bot', enabled: !!r.enabled, nodes: g.nodes as any, edges: g.edges,
      settings: { ...DEFAULT_SETTINGS, ...(p(r.settings) ?? {}) }, createdAt: r.created_at, updatedAt: ms(r.updated_at),
    };
  }
  private flowRow(r: any): Flow {
    return {
      id: r.id, name: r.name, description: r.description, kind: 'flow', enabled: !!r.enabled, nodes: p(r.nodes) ?? [], edges: p(r.edges) ?? [],
      settings: { ...DEFAULT_SETTINGS, ...(p(r.settings) ?? {}) }, createdAt: r.created_at, updatedAt: ms(r.updated_at),
    };
  }
  override listFlows(): Flow[] {
    const a = (this.db.prepare('SELECT * FROM agents WHERE deleted_at IS NULL').all() as any[]).map((r) => this.agentToFlow(r));
    const f = (this.db.prepare('SELECT * FROM flows WHERE deleted_at IS NULL').all() as any[]).map((r) => this.flowRow(r));
    return [...a, ...f].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
  }
  override getFlow(id: string): Flow | null {
    const a = this.db.prepare('SELECT * FROM agents WHERE id = ? AND deleted_at IS NULL').get(id);
    if (a) return this.agentToFlow(a);
    const f = this.db.prepare('SELECT * FROM flows WHERE id = ? AND deleted_at IS NULL').get(id);
    return f ? this.flowRow(f) : null;
  }
  override findFlow(idOrName: string): Flow | null {
    return this.getFlow(idOrName) ?? this.listFlows().find((f) => f.name.toLowerCase() === idOrName.toLowerCase()) ?? null;
  }
  sourceType(id: string): 'agent' | 'flow' {
    return this.db.prepare('SELECT 1 FROM agents WHERE id = ?').get(id) ? 'agent' : 'flow';
  }
  override saveFlow(input: Partial<Flow> & { name: string }): Flow {
    const existing = input.id ? this.getFlow(input.id) : null;
    const id = input.id ?? newId('flow');
    const kind = input.kind ?? existing?.kind ?? 'flow';
    const nodes = input.nodes ?? existing?.nodes ?? [];
    const edges = input.edges ?? existing?.edges ?? [];
    const settings = { ...DEFAULT_SETTINGS, ...(existing?.settings ?? {}), ...(input.settings ?? {}) };
    const base = {
      name: input.name, description: input.description ?? existing?.description ?? '',
      enabled: (input.enabled ?? existing?.enabled ?? true) ? 1 : 0, settings: JSON.stringify(settings),
    };
    const shape = kind === 'bot' ? agentShape(nodes as any) : null;
    this.repo.tx(() => {
      if (shape) {
        const { prompt = '', ...aiConfig } = shape.ai.config ?? {};
        this.repo.upsert('agents', id, {
          ...base, prompt: String(prompt), ai: JSON.stringify({ ...shape.ai, config: aiConfig }),
          triggers: JSON.stringify(shape.triggers), approval: shape.approval ? JSON.stringify(shape.approval) : null,
          outputs: JSON.stringify(shape.outputs), ...(existing ? {} : { created_at: input.createdAt ?? now() }),
        });
        if (this.repo.get('flows', id)) this.repo.remove('flows', id);
      } else {
        this.repo.upsert('flows', id, { ...base, nodes: JSON.stringify(nodes), edges: JSON.stringify(edges), ...(existing ? {} : { created_at: input.createdAt ?? now() }) });
        if (this.repo.get('agents', id)) this.repo.remove('agents', id);
      }
    });
    return this.getFlow(id)!;
  }
  override deleteFlow(id: string) {
    this.repo.tx(() => {
      if (this.repo.get('agents', id)) this.repo.remove('agents', id);
      if (this.repo.get('flows', id)) this.repo.remove('flows', id);
    });
    this.db.prepare('DELETE FROM trigger_state WHERE source_id = ?').run(id);
  }

  // ---------- trigger state ----------
  override getTriggerState(flowId: string, nodeId: string) {
    const r: any = this.db.prepare('SELECT * FROM trigger_state WHERE source_id = ? AND node_id = ?').get(flowId, nodeId);
    return { lastCheckedAt: r?.last_checked_at ?? null, lastFiredAt: r?.last_fired_at ?? null, state: p(r?.state) ?? {} };
  }
  override setTriggerState(flowId: string, nodeId: string, patch: { lastCheckedAt?: string; lastFiredAt?: string; state?: any }) {
    const cur = this.getTriggerState(flowId, nodeId);
    this.db.prepare(`INSERT INTO trigger_state (source_id, node_id, last_checked_at, last_fired_at, state) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_id, node_id) DO UPDATE SET last_checked_at=excluded.last_checked_at, last_fired_at=excluded.last_fired_at, state=excluded.state`)
      .run(flowId, nodeId, patch.lastCheckedAt ?? cur.lastCheckedAt, patch.lastFiredAt ?? cur.lastFiredAt, JSON.stringify(patch.state ?? cur.state));
  }

  // ---------- runs ----------
  private rowToRun(r: any): Run {
    return {
      id: r.id, flowId: r.source_id, flowName: r.source_name, status: r.status, trigger: p(r.trigger), output: p(r.output), error: r.error,
      createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, attempt: r.attempt, seenAt: r.seen_at ?? null,
      editedResult: r.edited_result ?? null, editedAt: r.edited_at ?? null, sourceType: r.source_type,
    } as Run;
  }
  override createRun(r: Parameters<Store['createRun']>[0]): Run {
    const run: Run = { ...r, id: newId('run'), createdAt: now(), startedAt: null, finishedAt: null, output: null, error: null, attempt: r.attempt ?? 1, seenAt: null, editedResult: null, editedAt: null };
    this.db.prepare(`INSERT INTO runs (id, source_type, source_id, source_name, status, trigger, created_at, attempt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(run.id, this.sourceType(run.flowId), run.flowId, run.flowName, run.status, JSON.stringify(run.trigger), run.createdAt, run.attempt);
    return run;
  }
  override getRun(id: string): Run | null {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
    return r ? this.rowToRun(r) : null;
  }
  override listRuns(opts: { flowId?: string; status?: string; limit?: number; unseen?: boolean } = {}): Run[] {
    const where: string[] = []; const vals: any[] = [];
    if (opts.unseen) where.push(`seen_at IS NULL AND status IN ('success','error')`);
    if (opts.flowId) { where.push('source_id = ?'); vals.push(opts.flowId); }
    if (opts.status) { where.push('status = ?'); vals.push(opts.status); }
    return (this.db.prepare(`SELECT * FROM runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`).all(...vals, opts.limit ?? 100) as any[]).map((r) => this.rowToRun(r));
  }
  override runsWithStatus(...statuses: string[]): Run[] {
    return (this.db.prepare(`SELECT * FROM runs WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at`).all(...statuses) as any[]).map((r) => this.rowToRun(r));
  }
  override deleteRuns(flowId?: string) {
    const ids = (flowId
      ? this.db.prepare(`SELECT id FROM runs WHERE source_id = ? AND status NOT IN ('running','waiting','queued')`).all(flowId)
      : this.db.prepare(`SELECT id FROM runs WHERE status NOT IN ('running','waiting','queued')`).all()) as any[];
    for (const { id } of ids) {
      this.db.prepare('DELETE FROM run_steps WHERE run_id = ?').run(id);
      this.db.prepare('DELETE FROM approvals WHERE run_id = ?').run(id);
      this.db.prepare('DELETE FROM runs WHERE id = ?').run(id);
    }
    return ids.length;
  }
  override stats() {
    const byStatus = this.db.prepare(`SELECT status, COUNT(*) AS n FROM runs WHERE created_at > ? GROUP BY status`).all(new Date(Date.now() - 86400_000).toISOString()) as any[];
    const c = this.db.prepare(`SELECT (SELECT COUNT(*) FROM agents WHERE deleted_at IS NULL) + (SELECT COUNT(*) FROM flows WHERE deleted_at IS NULL) AS n,
      (SELECT COALESCE(SUM(enabled),0) FROM agents WHERE deleted_at IS NULL) + (SELECT COALESCE(SUM(enabled),0) FROM flows WHERE deleted_at IS NULL) AS e`).get() as any;
    const pending = this.db.prepare(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending' AND kind != 'result'`).get() as any;
    const unseen = this.db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE seen_at IS NULL AND status IN ('success','error')`).get() as any;
    return { last24h: Object.fromEntries(byStatus.map((r) => [r.status, r.n])), flows: c.n ?? 0, enabledFlows: c.e ?? 0, pendingApprovals: pending.n ?? 0, unseenResults: unseen.n ?? 0 };
  }

  // ---------- approvals ----------
  private rowToApproval(r: any): Approval {
    return {
      id: r.id, runId: r.run_id, flowId: r.source_id, nodeId: r.node_id, stepKey: r.step_key, kind: r.kind, title: r.title, message: r.message,
      fields: p(r.fields) ?? [], status: r.status, response: p(r.response), createdAt: r.created_at, respondedAt: r.responded_at, expiresAt: r.expires_at,
    };
  }
  override createApproval(a: Parameters<Store['createApproval']>[0]): Approval {
    const ap: Approval = { ...a, id: newId('apr'), createdAt: now(), respondedAt: null, response: null, status: a.status ?? 'pending' };
    this.db.prepare(`INSERT INTO approvals (id, run_id, source_id, node_id, step_key, kind, title, message, fields, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(ap.id, ap.runId, ap.flowId, ap.nodeId, ap.stepKey, ap.kind, ap.title, ap.message, JSON.stringify(ap.fields), ap.status, ap.createdAt, ap.expiresAt);
    return ap;
  }
  override getApproval(id: string): Approval | null {
    const r = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
    return r ? this.rowToApproval(r) : null;
  }
  override findApproval(runId: string, stepKey: string): Approval | null {
    const r = this.db.prepare('SELECT * FROM approvals WHERE run_id = ? AND step_key = ? ORDER BY created_at DESC LIMIT 1').get(runId, stepKey);
    return r ? this.rowToApproval(r) : null;
  }
  override listApprovals(status?: string, limit = 100): Approval[] {
    return ((status
      ? this.db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
      : this.db.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?').all(limit)) as any[]).map((r) => this.rowToApproval(r));
  }

  // ---------- skills (synced) ----------
  private rowToSkill(r: any): Skill { return { id: r.id, name: r.name, description: r.description, instructions: r.instructions, createdAt: r.created_at, updatedAt: ms(r.updated_at) }; }
  override listSkills(): Skill[] { return (this.db.prepare('SELECT * FROM skills WHERE deleted_at IS NULL ORDER BY name').all() as any[]).map((r) => this.rowToSkill(r)); }
  override getSkill(id: string): Skill | null {
    const r = this.db.prepare('SELECT * FROM skills WHERE deleted_at IS NULL AND (id = ? OR lower(name) = lower(?))').get(id, id);
    return r ? this.rowToSkill(r) : null;
  }
  override saveSkill(s: Partial<Skill> & { name: string }): Skill {
    const id = s.id ?? newId('skill');
    const existing = this.repo.get('skills', id);
    this.repo.upsert('skills', id, {
      name: s.name, description: s.description ?? existing?.description ?? '', instructions: s.instructions ?? existing?.instructions ?? '',
      ...(existing ? {} : { created_at: now() }),
    });
    return this.getSkill(id)!;
  }
  override deleteSkill(id: string) { this.repo.remove('skills', id); }

  // ---------- chats (synced) ----------
  private chatRow(r: any): Chat {
    return {
      id: r.id, title: r.title, agent: r.agent, integrationId: r.integration_id, model: r.model, cwd: r.cwd, mode: r.mode, skillId: r.skill_id,
      sessionId: r.session_id, pinned: !!r.pinned, createdAt: r.created_at, updatedAt: ms(r.updated_at), lastMessage: r.last_message ?? undefined,
    };
  }
  private msgRow(r: any): ChatMessage {
    return { id: r.id, chatId: r.chat_id, role: r.role, content: r.content, attachments: p(r.attachments) ?? [], status: r.status, error: r.error, meta: p(r.meta) ?? {}, createdAt: r.created_at };
  }
  override listChats(): Chat[] {
    return (this.db.prepare(`SELECT c.*, (SELECT substr(content, 1, 140) FROM chat_messages m WHERE m.chat_id = c.id AND m.deleted_at IS NULL ORDER BY created_at DESC LIMIT 1) AS last_message
      FROM chats c WHERE c.deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC`).all() as any[]).map((r) => this.chatRow(r));
  }
  override getChat(id: string): Chat | null {
    const r = this.db.prepare('SELECT * FROM chats WHERE id = ? AND deleted_at IS NULL').get(id);
    return r ? this.chatRow(r) : null;
  }
  override saveChat(c: Partial<Chat> & { agent: Chat['agent'] }): Chat {
    const id = c.id ?? newId('chat');
    const existing = this.getChat(id);
    const pick = <K extends keyof Chat>(k: K, d: Chat[K]) => (c[k] !== undefined ? c[k] : existing?.[k] ?? d);
    this.repo.upsert('chats', id, {
      title: pick('title', 'Nova conversa'), agent: c.agent, integration_id: pick('integrationId', null), model: pick('model', null), cwd: pick('cwd', null),
      mode: pick('mode', 'read'), skill_id: pick('skillId', null), session_id: pick('sessionId', null), pinned: pick('pinned', false) ? 1 : 0,
      ...(existing ? {} : { created_at: now() }),
    });
    return this.getChat(id)!;
  }
  override deleteChat(id: string) {
    this.repo.tx(() => {
      for (const m of this.db.prepare('SELECT id FROM chat_messages WHERE chat_id = ? AND deleted_at IS NULL').all(id) as any[]) this.repo.remove('chat_messages', m.id);
      this.repo.remove('chats', id);
    });
  }
  override listMessages(chatId: string): ChatMessage[] {
    return (this.db.prepare('SELECT * FROM chat_messages WHERE chat_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid').all(chatId) as any[]).map((r) => this.msgRow(r));
  }
  override getMessage(id: string): ChatMessage | null {
    const r = this.db.prepare('SELECT * FROM chat_messages WHERE id = ? AND deleted_at IS NULL').get(id);
    return r ? this.msgRow(r) : null;
  }
  override addMessage(m: Omit<ChatMessage, 'id' | 'createdAt'>): ChatMessage {
    const id = newId('msg');
    this.repo.upsert('chat_messages', id, {
      chat_id: m.chatId, role: m.role, content: m.content, attachments: JSON.stringify(m.attachments ?? []), status: m.status, error: m.error,
      meta: JSON.stringify(m.meta ?? {}), created_at: now(),
    });
    return this.getMessage(id)!;
  }
  override updateMessage(id: string, patch: Partial<Pick<ChatMessage, 'content' | 'status' | 'error' | 'meta'>>) {
    const f: Record<string, unknown> = {};
    if (patch.content !== undefined) f.content = patch.content;
    if (patch.status !== undefined) f.status = patch.status;
    if (patch.error !== undefined) f.error = patch.error;
    if (patch.meta !== undefined) f.meta = JSON.stringify(patch.meta);
    if (Object.keys(f).length) this.repo.upsert('chat_messages', id, f);
  }
  override deleteMessage(id: string) { this.repo.remove('chat_messages', id); }
}
