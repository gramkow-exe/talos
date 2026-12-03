import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type {
  Approval, Chat, ChatMessage, Flow, FlowSettings, Integration, Run, RunStep, Skill,
} from './types.ts';

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const p = (v: unknown) => (v === null || v === undefined ? null : JSON.parse(String(v)));

export const DEFAULT_SETTINGS: FlowSettings = {
  concurrency: 1,
  timeoutSec: 900,
  retry: { max: 0, backoffSec: 10 },
  resumeOnBoot: true,
  notifyOn: 'error',
  resultMode: 'popup',
};

function rowToFlow(r: any): Flow {
  return {
    id: r.id, name: r.name, description: r.description, kind: r.kind, enabled: !!r.enabled,
    nodes: p(r.nodes) ?? [], edges: p(r.edges) ?? [],
    settings: { ...DEFAULT_SETTINGS, ...(p(r.settings) ?? {}) },
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function rowToRun(r: any): Run {
  return {
    id: r.id, flowId: r.flow_id, flowName: r.flow_name, status: r.status, trigger: p(r.trigger),
    output: p(r.output), error: r.error, createdAt: r.created_at, startedAt: r.started_at,
    finishedAt: r.finished_at, attempt: r.attempt, seenAt: r.seen_at ?? null,
    editedResult: r.edited_result ?? null, editedAt: r.edited_at ?? null,
  };
}
function rowToStep(r: any): RunStep {
  return {
    id: r.id, runId: r.run_id, nodeId: r.node_id, nodeName: r.node_name, nodeType: r.node_type,
    stepKey: r.step_key, status: r.status, input: p(r.input), output: p(r.output), ports: p(r.ports) ?? undefined, log: r.log,
    error: r.error, attempt: r.attempt, startedAt: r.started_at, finishedAt: r.finished_at,
  };
}
function rowToApproval(r: any): Approval {
  return {
    id: r.id, runId: r.run_id, flowId: r.flow_id, nodeId: r.node_id, stepKey: r.step_key, kind: r.kind,
    title: r.title, message: r.message, fields: p(r.fields) ?? [], status: r.status, response: p(r.response),
    createdAt: r.created_at, respondedAt: r.responded_at, expiresAt: r.expires_at,
  };
}
function rowToIntegration(r: any): Integration {
  return {
    id: r.id, type: r.type, name: r.name, config: p(r.config) ?? {}, secrets: p(r.secrets) ?? [],
    status: r.status, info: r.info, checkedAt: r.checked_at, createdAt: r.created_at,
  };
}
function rowToSkill(r: any): Skill {
  return {
    id: r.id, name: r.name, description: r.description, instructions: r.instructions,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export class Store {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  // ---------- flows ----------
  listFlows(): Flow[] {
    return this.db.prepare('SELECT * FROM flows ORDER BY updated_at DESC').all().map(rowToFlow);
  }
  getFlow(id: string): Flow | null {
    const r = this.db.prepare('SELECT * FROM flows WHERE id = ?').get(id);
    return r ? rowToFlow(r) : null;
  }
  findFlow(idOrName: string): Flow | null {
    return this.getFlow(idOrName) ?? (() => {
      const r = this.db.prepare('SELECT * FROM flows WHERE lower(name) = lower(?)').get(idOrName);
      return r ? rowToFlow(r) : null;
    })();
  }
  saveFlow(input: Partial<Flow> & { name: string }): Flow {
    const existing = input.id ? this.getFlow(input.id) : null;
    const ts = now();
    const flow: Flow = {
      id: input.id ?? newId('flow'),
      name: input.name,
      description: input.description ?? existing?.description ?? '',
      kind: input.kind ?? existing?.kind ?? 'flow',
      enabled: input.enabled ?? existing?.enabled ?? true,
      nodes: input.nodes ?? existing?.nodes ?? [],
      edges: input.edges ?? existing?.edges ?? [],
      settings: { ...DEFAULT_SETTINGS, ...(existing?.settings ?? {}), ...(input.settings ?? {}) },
      createdAt: existing?.createdAt ?? input.createdAt ?? ts,
      updatedAt: ts,
    };
    this.db.prepare(`
      INSERT INTO flows (id, name, description, kind, enabled, nodes, edges, settings, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, kind=excluded.kind,
        enabled=excluded.enabled, nodes=excluded.nodes, edges=excluded.edges, settings=excluded.settings,
        updated_at=excluded.updated_at
    `).run(flow.id, flow.name, flow.description, flow.kind, flow.enabled ? 1 : 0,
      j(flow.nodes), j(flow.edges), j(flow.settings), flow.createdAt, flow.updatedAt);
    return flow;
  }
  deleteFlow(id: string) {
    this.db.prepare('DELETE FROM flows WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM trigger_state WHERE flow_id = ?').run(id);
  }

  // ---------- trigger state ----------
  getTriggerState(flowId: string, nodeId: string): { lastCheckedAt: string | null; lastFiredAt: string | null; state: any } {
    const r: any = this.db.prepare('SELECT * FROM trigger_state WHERE flow_id = ? AND node_id = ?').get(flowId, nodeId);
    return { lastCheckedAt: r?.last_checked_at ?? null, lastFiredAt: r?.last_fired_at ?? null, state: p(r?.state) ?? {} };
  }
  setTriggerState(flowId: string, nodeId: string, patch: { lastCheckedAt?: string; lastFiredAt?: string; state?: any }) {
    const cur = this.getTriggerState(flowId, nodeId);
    this.db.prepare(`
      INSERT INTO trigger_state (flow_id, node_id, last_checked_at, last_fired_at, state) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(flow_id, node_id) DO UPDATE SET last_checked_at=excluded.last_checked_at,
        last_fired_at=excluded.last_fired_at, state=excluded.state
    `).run(flowId, nodeId, patch.lastCheckedAt ?? cur.lastCheckedAt, patch.lastFiredAt ?? cur.lastFiredAt,
      j(patch.state ?? cur.state));
  }

  // ---------- runs ----------
  createRun(r: Omit<Run, 'id' | 'createdAt' | 'startedAt' | 'finishedAt' | 'output' | 'error' | 'attempt' | 'seenAt' | 'editedResult' | 'editedAt'> & { attempt?: number }): Run {
    const run: Run = {
      ...r, id: newId('run'), createdAt: now(), startedAt: null, finishedAt: null, output: null, error: null,
      attempt: r.attempt ?? 1, seenAt: null, editedResult: null, editedAt: null,
    };
    this.db.prepare(`INSERT INTO runs (id, flow_id, flow_name, status, trigger, output, error, created_at, started_at, finished_at, attempt)
      VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?)`)
      .run(run.id, run.flowId, run.flowName, run.status, j(run.trigger), run.createdAt, run.attempt);
    return run;
  }
  updateRun(id: string, patch: Partial<Pick<Run, 'status' | 'output' | 'error' | 'startedAt' | 'finishedAt' | 'attempt'>>) {
    const sets: string[] = []; const vals: any[] = [];
    if (patch.status !== undefined) { sets.push('status = ?'); vals.push(patch.status); }
    if (patch.output !== undefined) { sets.push('output = ?'); vals.push(j(patch.output)); }
    if (patch.error !== undefined) { sets.push('error = ?'); vals.push(patch.error); }
    if (patch.startedAt !== undefined) { sets.push('started_at = ?'); vals.push(patch.startedAt); }
    if (patch.finishedAt !== undefined) { sets.push('finished_at = ?'); vals.push(patch.finishedAt); }
    if (patch.attempt !== undefined) { sets.push('attempt = ?'); vals.push(patch.attempt); }
    if (!sets.length) return;
    this.db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }
  getRun(id: string): Run | null {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
    return r ? rowToRun(r) : null;
  }
  listRuns(opts: { flowId?: string; status?: string; limit?: number; unseen?: boolean } = {}): Run[] {
    const where: string[] = []; const vals: any[] = [];
    if (opts.unseen) where.push(`seen_at IS NULL AND status IN ('success','error')`);
    if (opts.flowId) { where.push('flow_id = ?'); vals.push(opts.flowId); }
    if (opts.status) { where.push('status = ?'); vals.push(opts.status); }
    const sql = `SELECT * FROM runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`;
    return this.db.prepare(sql).all(...vals, opts.limit ?? 100).map(rowToRun);
  }
  runsWithStatus(...statuses: string[]): Run[] {
    const q = statuses.map(() => '?').join(',');
    return this.db.prepare(`SELECT * FROM runs WHERE status IN (${q}) ORDER BY created_at`).all(...statuses).map(rowToRun);
  }
  /** Saves the user's edited result (Markdown). null/empty restores the original. */
  setEditedResult(id: string, text: string | null) {
    const t = text?.trim() ? text : null;
    this.db.prepare('UPDATE runs SET edited_result = ?, edited_at = ? WHERE id = ?').run(t, t ? now() : null, id);
  }
  markSeen(ids: string[]) {
    const ts = now();
    const st = this.db.prepare('UPDATE runs SET seen_at = ? WHERE id = ? AND seen_at IS NULL');
    for (const id of ids) st.run(ts, id);
  }
  markAllSeen(): string[] {
    const ids = (this.db.prepare(`SELECT id FROM runs WHERE seen_at IS NULL AND status IN ('success','error')`).all() as any[]).map((r) => r.id);
    this.markSeen(ids);
    return ids;
  }

  deleteRuns(flowId?: string) {
    const ids = (flowId
      ? this.db.prepare(`SELECT id FROM runs WHERE flow_id = ? AND status NOT IN ('running','waiting','queued')`).all(flowId)
      : this.db.prepare(`SELECT id FROM runs WHERE status NOT IN ('running','waiting','queued')`).all()) as any[];
    for (const { id } of ids) {
      this.db.prepare('DELETE FROM run_steps WHERE run_id = ?').run(id);
      this.db.prepare('DELETE FROM approvals WHERE run_id = ?').run(id);
      this.db.prepare('DELETE FROM runs WHERE id = ?').run(id);
    }
    return ids.length;
  }
  stats() {
    const byStatus = this.db.prepare(`SELECT status, COUNT(*) AS n FROM runs WHERE created_at > ? GROUP BY status`)
      .all(new Date(Date.now() - 86400_000).toISOString()) as any[];
    const flows = this.db.prepare('SELECT COUNT(*) AS n, SUM(enabled) AS e FROM flows').get() as any;
    const pending = this.db.prepare(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending' AND kind != 'result'`).get() as any;
    const unseen = this.db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE seen_at IS NULL AND status IN ('success','error')`).get() as any;
    return {
      last24h: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
      flows: flows.n ?? 0, enabledFlows: flows.e ?? 0, pendingApprovals: pending.n ?? 0, unseenResults: unseen.n ?? 0,
    };
  }

  /** Runs per local day and status for the last N days (dashboard chart). */
  dailyStats(days = 14): { day: string; status: string; count: number }[] {
    const since = new Date(Date.now() - days * 86400_000).toISOString();
    return this.db.prepare(`SELECT date(created_at, 'localtime') AS day, status, COUNT(*) AS count FROM runs
      WHERE created_at > ? GROUP BY day, status ORDER BY day`).all(since) as any[];
  }

  // ---------- steps ----------
  createStep(s: Omit<RunStep, 'id' | 'startedAt' | 'finishedAt' | 'log' | 'output' | 'error'>): RunStep {
    const step: RunStep = { ...s, id: newId('step'), startedAt: now(), finishedAt: null, log: '', output: null, error: null };
    this.db.prepare(`INSERT INTO run_steps (id, run_id, node_id, node_name, node_type, step_key, status, input, output, log, error, attempt, started_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '', NULL, ?, ?, NULL)`)
      .run(step.id, step.runId, step.nodeId, step.nodeName, step.nodeType, step.stepKey, step.status, j(step.input), step.attempt, step.startedAt);
    return step;
  }
  updateStep(id: string, patch: Partial<Pick<RunStep, 'status' | 'output' | 'error' | 'finishedAt' | 'attempt' | 'ports'>>) {
    const sets: string[] = []; const vals: any[] = [];
    if (patch.ports !== undefined) { sets.push('ports = ?'); vals.push(j(patch.ports)); }
    if (patch.status !== undefined) { sets.push('status = ?'); vals.push(patch.status); }
    if (patch.output !== undefined) { sets.push('output = ?'); vals.push(j(patch.output)); }
    if (patch.error !== undefined) { sets.push('error = ?'); vals.push(patch.error); }
    if (patch.finishedAt !== undefined) { sets.push('finished_at = ?'); vals.push(patch.finishedAt); }
    if (patch.attempt !== undefined) { sets.push('attempt = ?'); vals.push(patch.attempt); }
    if (!sets.length) return;
    this.db.prepare(`UPDATE run_steps SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }
  appendStepLog(id: string, text: string) {
    this.db.prepare(`UPDATE run_steps SET log = substr(log || ?, -200000) WHERE id = ?`).run(text, id);
  }
  listSteps(runId: string): RunStep[] {
    return this.db.prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY started_at, rowid').all(runId).map(rowToStep);
  }
  /** Completed steps of a run keyed by stepKey — used to replay a run after a restart. */
  completedSteps(runId: string): Map<string, RunStep> {
    const m = new Map<string, RunStep>();
    for (const s of this.listSteps(runId)) if (s.status === 'success' || s.status === 'skipped') m.set(s.stepKey, s);
    return m;
  }

  // ---------- approvals ----------
  createApproval(a: Omit<Approval, 'id' | 'createdAt' | 'respondedAt' | 'response' | 'status'> & { status?: Approval['status'] }): Approval {
    const ap: Approval = { ...a, id: newId('apr'), createdAt: now(), respondedAt: null, response: null, status: a.status ?? 'pending' };
    this.db.prepare(`INSERT INTO approvals (id, run_id, flow_id, node_id, step_key, kind, title, message, fields, status, response, created_at, responded_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)`)
      .run(ap.id, ap.runId, ap.flowId, ap.nodeId, ap.stepKey, ap.kind, ap.title, ap.message, j(ap.fields), ap.status, ap.createdAt, ap.expiresAt);
    return ap;
  }
  getApproval(id: string): Approval | null {
    const r = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
    return r ? rowToApproval(r) : null;
  }
  findApproval(runId: string, stepKey: string): Approval | null {
    const r = this.db.prepare('SELECT * FROM approvals WHERE run_id = ? AND step_key = ? ORDER BY created_at DESC LIMIT 1').get(runId, stepKey);
    return r ? rowToApproval(r) : null;
  }
  listApprovals(status?: string, limit = 100): Approval[] {
    return (status
      ? this.db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
      : this.db.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?').all(limit)).map(rowToApproval);
  }
  respondApproval(id: string, status: Approval['status'], response: any) {
    this.db.prepare('UPDATE approvals SET status = ?, response = ?, responded_at = ? WHERE id = ?').run(status, j(response), now(), id);
  }

  // ---------- integrations ----------
  listIntegrations(): Integration[] {
    return this.db.prepare('SELECT * FROM integrations ORDER BY created_at').all().map(rowToIntegration);
  }
  getIntegration(id: string): Integration | null {
    const r = this.db.prepare('SELECT * FROM integrations WHERE id = ?').get(id);
    return r ? rowToIntegration(r) : null;
  }
  saveIntegration(i: Partial<Integration> & { type: string; name: string }): Integration {
    const existing = i.id ? this.getIntegration(i.id) : null;
    const it: Integration = {
      id: i.id ?? newId('int'), type: i.type, name: i.name,
      config: i.config ?? existing?.config ?? {}, secrets: i.secrets ?? existing?.secrets ?? [],
      status: i.status ?? existing?.status ?? 'unknown', info: i.info ?? existing?.info ?? '',
      checkedAt: i.checkedAt ?? existing?.checkedAt ?? null, createdAt: existing?.createdAt ?? now(),
    };
    this.db.prepare(`INSERT INTO integrations (id, type, name, config, secrets, status, info, checked_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET type=excluded.type, name=excluded.name, config=excluded.config, secrets=excluded.secrets,
        status=excluded.status, info=excluded.info, checked_at=excluded.checked_at`)
      .run(it.id, it.type, it.name, j(it.config), j(it.secrets), it.status, it.info, it.checkedAt, it.createdAt);
    return it;
  }
  deleteIntegration(id: string) { this.db.prepare('DELETE FROM integrations WHERE id = ?').run(id); }

  // ---------- skills ----------
  listSkills(): Skill[] { return this.db.prepare('SELECT * FROM skills ORDER BY name').all().map(rowToSkill); }
  getSkill(id: string): Skill | null {
    const r = this.db.prepare('SELECT * FROM skills WHERE id = ? OR lower(name) = lower(?)').get(id, id);
    return r ? rowToSkill(r) : null;
  }
  saveSkill(s: Partial<Skill> & { name: string }): Skill {
    const existing = s.id ? this.getSkill(s.id) : null;
    const ts = now();
    const sk: Skill = {
      id: s.id ?? newId('skill'), name: s.name, description: s.description ?? existing?.description ?? '',
      instructions: s.instructions ?? existing?.instructions ?? '', createdAt: existing?.createdAt ?? ts, updatedAt: ts,
    };
    this.db.prepare(`INSERT INTO skills (id, name, description, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, instructions=excluded.instructions, updated_at=excluded.updated_at`)
      .run(sk.id, sk.name, sk.description, sk.instructions, sk.createdAt, sk.updatedAt);
    return sk;
  }
  deleteSkill(id: string) { this.db.prepare('DELETE FROM skills WHERE id = ?').run(id); }

  // ---------- chats ----------
  private rowToChat(r: any): Chat {
    return {
      id: r.id, title: r.title, agent: r.agent, integrationId: r.integration_id, model: r.model, cwd: r.cwd, mode: r.mode,
      skillId: r.skill_id, sessionId: r.session_id, pinned: !!r.pinned, createdAt: r.created_at, updatedAt: r.updated_at,
      lastMessage: r.last_message ?? undefined,
    };
  }
  private rowToMsg(r: any): ChatMessage {
    return {
      id: r.id, chatId: r.chat_id, role: r.role, content: r.content, attachments: p(r.attachments) ?? [], status: r.status,
      error: r.error, meta: p(r.meta) ?? {}, createdAt: r.created_at,
    };
  }
  listChats(): Chat[] {
    return this.db.prepare(`SELECT c.*, (SELECT substr(content, 1, 140) FROM chat_messages m WHERE m.chat_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message
      FROM chats c ORDER BY pinned DESC, updated_at DESC`).all().map((r) => this.rowToChat(r));
  }
  getChat(id: string): Chat | null {
    const r = this.db.prepare('SELECT * FROM chats WHERE id = ?').get(id);
    return r ? this.rowToChat(r) : null;
  }
  saveChat(c: Partial<Chat> & { agent: Chat['agent'] }): Chat {
    const existing = c.id ? this.getChat(c.id) : null;
    const ts = now();
    const chat: Chat = {
      id: c.id ?? newId('chat'), title: c.title ?? existing?.title ?? 'Nova conversa', agent: c.agent,
      integrationId: c.integrationId !== undefined ? c.integrationId : existing?.integrationId ?? null,
      model: c.model !== undefined ? c.model : existing?.model ?? null,
      cwd: c.cwd !== undefined ? c.cwd : existing?.cwd ?? null,
      mode: c.mode ?? existing?.mode ?? 'read',
      skillId: c.skillId !== undefined ? c.skillId : existing?.skillId ?? null,
      sessionId: c.sessionId !== undefined ? c.sessionId : existing?.sessionId ?? null,
      pinned: c.pinned ?? existing?.pinned ?? false,
      createdAt: existing?.createdAt ?? ts, updatedAt: c.updatedAt ?? ts,
    };
    this.db.prepare(`INSERT INTO chats (id, title, agent, integration_id, model, cwd, mode, skill_id, session_id, pinned, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, agent=excluded.agent, integration_id=excluded.integration_id, model=excluded.model,
        cwd=excluded.cwd, mode=excluded.mode, skill_id=excluded.skill_id, session_id=excluded.session_id, pinned=excluded.pinned, updated_at=excluded.updated_at`)
      .run(chat.id, chat.title, chat.agent, chat.integrationId, chat.model, chat.cwd, chat.mode, chat.skillId, chat.sessionId, chat.pinned ? 1 : 0, chat.createdAt, chat.updatedAt);
    return chat;
  }
  deleteChat(id: string) {
    this.db.prepare('DELETE FROM chat_messages WHERE chat_id = ?').run(id);
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
  }
  listMessages(chatId: string): ChatMessage[] {
    return this.db.prepare('SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at, rowid').all(chatId).map((r) => this.rowToMsg(r));
  }
  getMessage(id: string): ChatMessage | null {
    const r = this.db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id);
    return r ? this.rowToMsg(r) : null;
  }
  addMessage(m: Omit<ChatMessage, 'id' | 'createdAt'>): ChatMessage {
    const msg: ChatMessage = { ...m, id: newId('msg'), createdAt: now() };
    this.db.prepare(`INSERT INTO chat_messages (id, chat_id, role, content, attachments, status, error, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(msg.id, msg.chatId, msg.role, msg.content, j(msg.attachments), msg.status, msg.error, j(msg.meta), msg.createdAt);
    return msg;
  }
  updateMessage(id: string, patch: Partial<Pick<ChatMessage, 'content' | 'status' | 'error' | 'meta'>>) {
    const sets: string[] = []; const vals: any[] = [];
    if (patch.content !== undefined) { sets.push('content = ?'); vals.push(patch.content); }
    if (patch.status !== undefined) { sets.push('status = ?'); vals.push(patch.status); }
    if (patch.error !== undefined) { sets.push('error = ?'); vals.push(patch.error); }
    if (patch.meta !== undefined) { sets.push('meta = ?'); vals.push(j(patch.meta)); }
    if (sets.length) this.db.prepare(`UPDATE chat_messages SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }
  deleteMessage(id: string) { this.db.prepare('DELETE FROM chat_messages WHERE id = ?').run(id); }

  // ---------- settings ----------
  getSetting<T>(key: string, fallback: T): T {
    const r: any = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? JSON.parse(r.value) : fallback;
  }
  setSetting(key: string, value: unknown) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  }
}
