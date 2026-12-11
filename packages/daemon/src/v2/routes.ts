// REST API v2. Routes marked `remote` are also served to paired phones (device token) on the
// device listener; everything else is Mac-only (main token).
import type { IncomingMessage } from 'node:http';
import { hostname } from 'node:os';
import { uuidv7, type Mutation } from '@talos/core';
import type { Handler, RouteOpts } from '../api.ts';
import type { Engine } from '../engine/engine.ts';
import type { Store } from '../store.ts';
import { samplePayload } from '../nodes/triggers.ts';
import type { DataRepo } from './repo.ts';
import type { BrainV2, TaskView } from './brain.ts';
import type { Devices } from './devices.ts';
import { push, pull } from './sync.ts';
import { completeUpload, normalizeAudio, readStream, uploadedBytes, writeChunk } from './files.ts';
import { whisperBinary, whisperModel, type Transcriber } from './transcribe.ts';
import { ntfySettings, sendNtfy } from '../brain/reminders.ts';
import { remoteUrls, tailscaleInfo, tailscaleServe, REMOTE_PORT } from './net.ts';
import { registerCalendarRoutes } from './calendar/routes.ts';
import { VoiceTasks } from './voice.ts';
import { AUDIO_SUMMARY_ID, type AudioSummaries } from './audioSummary.ts';
import { nextRuns } from '../triggers/schedule.ts';
import { getNodeDef } from '../nodes/index.ts';
import { testIntegration } from '../integrations/index.ts';

type Add = (method: string, path: string, handler: Handler, opts?: RouteOpts) => void;
const R: RouteOpts = { remote: true };
const err = (status: number, message: string) => Object.assign(new Error(message), { status });

async function readRaw(req: IncomingMessage, max = 16 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > max) throw err(413, 'chunk grande demais (máx. 16 MB)'); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}

export interface V2Deps { repo: DataRepo; brain: BrainV2; devices: Devices; store: Store; engine: Engine; transcriber: Transcriber; audioSummaries: AudioSummaries; lanEnabled: () => boolean; bus?: { publish: (e: any) => void } }

export function registerV2Routes(add: Add, d: V2Deps) {
  const { repo, brain, devices, store, engine } = d;
  const deviceId = (ctx: { device: { id: string } | null }) => ctx.device?.id ?? 'mac';

  // ── pairing & devices ──────────────────────────────────────────────────
  add('POST', '/v2/pair', ({ body }) => {
    const r = devices.redeem(body?.code, body?.name, body?.platform);
    return { ...r, server: { name: hostname().replace(/\.local$/, ''), schema: 2 } };
  }, { public: true, remote: true });
  add('POST', '/v2/devices/pair', async () => {
    const { code, expiresAt } = devices.createPairingCode();
    const urls = await remoteUrls(d.lanEnabled());
    const payload = { v: 1, name: hostname().replace(/\.local$/, ''), code, urls };
    return { code, expiresAt, urls, payload, link: `talos://pair?d=${Buffer.from(JSON.stringify(payload)).toString('base64url')}` };
  });
  add('GET', '/v2/devices', () => devices.list());
  add('PUT', '/v2/devices/:id', ({ params, body }) => { devices.rename(params.id, body?.name ?? ''); return { ok: true }; });
  add('DELETE', '/v2/devices/:id', ({ params }) => { devices.revoke(params.id); return { ok: true }; });
  add('GET', '/v2/me', ({ device }) => ({ device, serverSeq: repo.currentSeq() }), R);

  // ── remote access status ───────────────────────────────────────────────
  add('GET', '/v2/remote', async () => ({ port: REMOTE_PORT, lan: d.lanEnabled(), tailscale: await tailscaleInfo(), urls: await remoteUrls(d.lanEnabled()) }));
  add('PUT', '/v2/remote', async ({ body }) => { if (typeof body?.lan === 'boolean') store.setSetting('remote.lan', body.lan); return { lan: d.lanEnabled() }; });
  add('POST', '/v2/remote/tailscale-serve', async () => ({ url: await tailscaleServe() }));

  // ── sync ───────────────────────────────────────────────────────────────
  add('GET', '/v2/sync/pull', (ctx) => {
    const since = Number(ctx.query.get('since') ?? 0) || 0;
    const r = pull(repo, since, Number(ctx.query.get('limit') ?? 1000));
    if (ctx.device) devices.touch(ctx.device.id, r.seq);
    return r;
  }, R);
  add('POST', '/v2/sync/push', (ctx) => {
    const r = push(repo, deviceId(ctx), ctx.body?.mutations ?? []);
    if (ctx.device) devices.touch(ctx.device.id);
    return { applied: r.applied, skipped: r.skipped, seq: r.seq };
  }, R);
  /** Same as push, for the Mac's own UI: mutations get the Mac's clock. */
  add('POST', '/v2/mutate', ({ body }) => {
    const ms: Mutation[] = (body?.mutations ?? []).map((m: Mutation) => ({ ...m, mid: m.mid || uuidv7() }));
    const res = repo.applyLocal(ms);
    return { results: res, seq: repo.currentSeq() };
  });

  // ── files (resumable uploads) ──────────────────────────────────────────
  add('GET', '/v2/files/:id/status', ({ params }) => ({ received: uploadedBytes(params.id), attachment: repo.get('attachments', params.id) }), R);
  add('PUT', '/v2/files/:id', async ({ req, params, query }) => {
    const offset = Number(query.get('offset') ?? 0);
    const received = writeChunk(params.id, offset, await readRaw(req));
    return { received };
  }, { remote: true, raw: true });
  add('POST', '/v2/files/:id/complete', async ({ params, body }) => {
    let r = completeUpload(params.id, body?.sha256);
    const att = repo.get('attachments', params.id, true);
    if (att?.kind === 'audio') r = (await normalizeAudio(params.id, att.mime)) ?? r;
    if (att) {
      repo.upsert('attachments', params.id, { size: r.size, sha256: r.sha256, upload_status: 'done', ...(repo.get('attachments', params.id)?.kind === 'audio' ? { transcript_status: 'pending', summary_status: 'pending' } : {}) });
      d.transcriber.tick().catch(() => {});
    }
    return r;
  }, R);
  add('GET', '/v2/files/:id', ({ params }) => {
    const a = repo.get('attachments', params.id);
    const { stream, size } = readStream(params.id);
    return { __stream: stream, size, contentType: a?.mime ?? 'application/octet-stream' };
  }, R);

  // ── brain: queries & domain actions ────────────────────────────────────
  add('GET', '/v2/today', ({ query }) => brain.today(query.get('date') ? new Date(query.get('date') + 'T12:00:00') : new Date()), R);
  add('GET', '/v2/search', ({ query }) => brain.search(query.get('q') ?? '', Number(query.get('limit') ?? 50)), R);
  add('GET', '/v2/lists', () => brain.lists(), R);
  add('GET', '/v2/tasks', ({ query }) => brain.listTasks((query.get('view') ?? 'open') as TaskView, { listId: query.get('list') ?? undefined }), R);
  add('POST', '/v2/tasks', ({ body }) => brain.createTask({ title: String(body?.title ?? body?.text ?? ''), listId: body?.listId, parentId: body?.parentId, noteId: body?.noteId, due: body?.due, when: body?.when, priority: body?.priority, rrule: body?.rrule, isHabit: body?.isHabit }), R);
  add('POST', '/v2/tasks/:id/toggle', ({ params, body }) => brain.toggleTask(params.id, body?.done), R);
  add('GET', '/v2/notes', ({ query }) => brain.listNotes({ folderId: query.has('folder') ? (query.get('folder') || null) : undefined, q: query.get('q') ?? undefined, archived: query.get('archived') === '1' }), R);
  add('GET', '/v2/notes/daily', () => brain.daily(), R);
  add('GET', '/v2/notes/:id', ({ params }) => { const n = brain.getNote(params.id); if (!n) throw err(404, 'Nota não encontrada'); return n; }, R);
  add('POST', '/v2/notes', ({ body }) => brain.createNote({ title: body?.title, markdown: body?.markdown ?? body?.body, folderId: body?.folderId, icon: body?.icon, kind: body?.kind, drawing: body?.drawing }), R);
  add('POST', '/v2/notes/:id/append', ({ params, body }) => brain.appendMarkdown(params.id, String(body?.markdown ?? body?.text ?? '')), R);
  add('DELETE', '/v2/notes/:id', ({ params }) => { brain.deleteNote(params.id); return { ok: true }; }, R);
  add('GET', '/v2/reminders', ({ query }) => brain.listReminders(query.get('status') === 'all' ? 'all' : 'active'), R);
  add('POST', '/v2/reminders', ({ body }) => brain.createReminder({ title: String(body?.title ?? ''), when: body?.when, remindAt: body?.remindAt, rrule: body?.rrule, body: body?.body, targetType: body?.targetType, targetId: body?.targetId }), R);
  add('POST', '/v2/reminders/:id/snooze', ({ params, body }) => brain.snoozeReminder(params.id, Number(body?.minutes ?? 10)), R);
  add('POST', '/v2/reminders/:id/done', ({ params }) => brain.completeReminder(params.id), R);
  add('GET', '/v2/events', ({ query }) => {
    const from = query.get('from') ?? new Date().toISOString();
    const to = query.get('to') ?? new Date(Date.now() + 7 * 86400_000).toISOString();
    return brain.events(from, to);
  }, R);

  // ── settings (desktop "Ajustes") ───────────────────────────────────────
  add('GET', '/v2/settings', () => ({
    ntfy: ntfySettings(store), defaultTime: store.getSetting<string>('brain.defaultTime', '09:00'),
    transcription: { binary: whisperBinary(), model: whisperModel() },
  }));
  add('PUT', '/v2/settings', ({ body }) => {
    if (body?.ntfy) store.setSetting('ntfy', { ...ntfySettings(store), ...body.ntfy });
    if (typeof body?.defaultTime === 'string' && /^\d{1,2}:\d{2}$/.test(body.defaultTime)) store.setSetting('brain.defaultTime', body.defaultTime);
    return { ntfy: ntfySettings(store), defaultTime: store.getSetting<string>('brain.defaultTime', '09:00') };
  });
  add('POST', '/v2/settings/test-ntfy', async () => {
    await sendNtfy({ ...ntfySettings(store), enabled: true }, { title: 'Talos', message: 'Teste de notificação ✅', tags: ['white_check_mark'] });
    return { ok: true };
  });

  // ── automation from a phone (needs the Mac online) ─────────────────────
  add('GET', '/v2/runs', ({ query }) => store.listRuns({ flowId: query.get('source') ?? undefined, status: query.get('status') ?? undefined, limit: Number(query.get('limit') ?? 50), unseen: query.get('unseen') === '1' }), R);
  add('GET', '/v2/runs/:id', ({ params }) => { const r = store.getRun(params.id); if (!r) throw err(404, 'Execução não encontrada'); return { ...r, steps: store.listSteps(r.id) }; }, R);
  add('POST', '/v2/runs/:id/seen', ({ params }) => { store.markSeen([params.id]); return { ok: true }; }, R);
  add('POST', '/v2/run/:id', ({ params, body }) => {
    if (params.id === AUDIO_SUMMARY_ID) { d.transcriber.tick().then(() => d.audioSummaries.tick(true)).catch(() => {}); return { id: null, queued: d.audioSummaries.pending() }; }
    const f = store.getFlow(params.id);
    if (!f) throw err(404, 'Agente/fluxo não encontrado');
    const node = body?.nodeId ? f.nodes.find((n) => n.id === body.nodeId) : f.nodes.find((n) => n.type === 'trigger.manual') ?? undefined;
    const payload = body?.payload ?? (node ? samplePayload(node.type, node.config) : {});
    return engine.trigger(f, { nodeId: node?.id ?? null, type: node?.type ?? 'manual', payload, test: !!body?.test });
  }, R);
  add('GET', '/v2/approvals', ({ query }) => store.listApprovals(query.get('status') ?? 'pending'), R);
  add('POST', '/v2/approvals/:id', ({ params, body }) => { const a = engine.respond(params.id, body ?? {}); if (!a) throw err(404, 'Não encontrado'); return a; }, R);

  // ── add task by voice (audio → whisper → Claude picks the list) ────────
  const voice = new VoiceTasks(store, repo, brain, d.transcriber);
  add('POST', '/v2/voice-task', async ({ body }) => {
    if (body?.attachmentId) return voice.fromAudio(String(body.attachmentId));
    if (typeof body?.text === 'string') return voice.fromText(body.text);
    throw err(400, 'Envie attachmentId ou text');
  }, R);

  // ── automations overview for the phone (agents + flows, schedules, last run) ──
  const summary = (f: any) => {
    const triggers = (f.nodes ?? []).filter((n: any) => String(n.type).startsWith('trigger.'));
    const schedules = triggers.filter((n: any) => n.type === 'trigger.schedule' && n.config?.cron).map((n: any) => ({ cron: n.config.cron, timezone: n.config.timezone || null, next: nextRuns(n.config.cron, n.config.timezone, 3) }));
    const next = schedules.flatMap((s: any) => s.next).sort()[0] ?? null;
    const last = store.listRuns({ flowId: f.id, limit: 1 })[0] ?? null;
    return {
      id: f.id, kind: f.kind === 'bot' ? 'agent' : 'flow', name: f.name, description: f.description ?? '', icon: f.icon ?? null, enabled: !!f.enabled,
      triggers: triggers.map((n: any) => ({ type: n.type, label: getNodeDef(n.type)?.label ?? n.type })),
      schedules, nextRun: f.enabled ? next : null,
      lastRun: last ? { id: last.id, status: last.status, at: last.finishedAt ?? last.startedAt ?? last.createdAt, error: last.error } : null,
    };
  };
  add('GET', '/v2/automations', () => [d.audioSummaries.summary(), ...store.listFlows().map(summary).sort((a, b) => (a.nextRun ?? '9') < (b.nextRun ?? '9') ? -1 : 1)], R);
  add('PUT', '/v2/automations/:id', ({ params, body }) => {
    if (params.id === AUDIO_SUMMARY_ID) {
      if (typeof body?.enabled === 'boolean') d.audioSummaries.setEnabled(body.enabled);
      return d.audioSummaries.summary();
    }
    const f = store.getFlow(params.id);
    if (!f) throw err(404, 'Agente/fluxo não encontrado');
    const saved = store.saveFlow({ ...f, ...(typeof body?.enabled === 'boolean' ? { enabled: body.enabled } : {}) });
    d.bus?.publish({ type: 'flows.changed' });
    return summary(saved);
  }, R);
  add('GET', '/v2/integrations', () => store.listIntegrations().map((i) => ({ id: i.id, name: i.name, type: i.type, status: i.status, info: (i as any).info ?? null, checkedAt: (i as any).checkedAt ?? null })), R);
  add('POST', '/v2/integrations/:id/test', async ({ params }) => { const i = await testIntegration(store, params.id); return { id: i.id, status: i.status, info: (i as any).info ?? null }; }, R);

  // ── external calendars (Apple / Google sync) ───────────────────────────
  registerCalendarRoutes(add, repo);
}
