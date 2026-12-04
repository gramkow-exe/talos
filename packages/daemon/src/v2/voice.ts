// "Add task by voice": a recorded audio (or plain text) becomes one or more tasks. The Mac transcribes the
// audio (whisper.cpp), then Claude Code reads the transcript together with the user's lists and returns a
// JSON payload picking the list, date, time and priority. Without Claude it falls back to the PT date
// parser and the Inbox.
import { parseWhen, uuidv7 } from '@talos/core';
import type { Store } from '../store.ts';
import type { DataRepo } from './repo.ts';
import type { BrainV2 } from './brain.ts';
import type { Transcriber } from './transcribe.ts';
import { loadIntegration } from '../integrations/index.ts';
import { runAgentCli } from '../agents.ts';
import { log } from '../log.ts';

export interface VoiceTask { title: string; list_id: string | null; due_date: string | null; due_time: string | null; priority: number }
export interface VoiceResult { transcript: string; tasks: any[]; via: 'claude' | 'parser' }

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const WEEK = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

export class VoiceTasks {
  private store: Store; private repo: DataRepo; private brain: BrainV2; private transcriber: Transcriber;
  constructor(store: Store, repo: DataRepo, brain: BrainV2, transcriber: Transcriber) { this.store = store; this.repo = repo; this.brain = brain; this.transcriber = transcriber; }

  /** Waits for the attachment's transcript (the transcriber runs in the background). */
  async transcriptOf(attachmentId: string, timeoutMs = 120_000): Promise<string> {
    const end = Date.now() + timeoutMs;
    this.transcriber.tick().catch(() => {});
    while (Date.now() < end) {
      const a = this.repo.get('attachments', attachmentId) as any;
      if (!a) throw Object.assign(new Error('Áudio não encontrado (ainda não sincronizou?)'), { status: 404 });
      if (a.transcript_status === 'done') return String(a.transcript ?? '').trim();
      if (a.transcript_status === 'error' || a.transcript_status === 'unavailable')
        throw Object.assign(new Error(a.transcript_status === 'unavailable' ? 'Transcrição indisponível no Mac (instale o whisper.cpp e um modelo)' : 'Falha ao transcrever o áudio'), { status: 422 });
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw Object.assign(new Error('A transcrição demorou demais'), { status: 504 });
  }

  async fromAudio(attachmentId: string): Promise<VoiceResult> {
    const transcript = await this.transcriptOf(attachmentId);
    const r = await this.fromText(transcript);
    // Keep the audio with the (first) task it produced.
    if (r.tasks[0]) this.repo.upsert('attachments', attachmentId, { owner_type: 'task', owner_id: r.tasks[0].id });
    return r;
  }

  async fromText(text: string): Promise<VoiceResult> {
    const transcript = text.trim();
    if (!transcript) throw Object.assign(new Error('Não ouvi nada no áudio'), { status: 422 });
    let tasks: VoiceTask[] | null = null;
    try { tasks = await this.classify(transcript); }
    catch (e: any) { log.warn('voz → tarefa: Claude indisponível, usando o parser', e.message); }
    const via = tasks ? 'claude' : 'parser';
    if (!tasks?.length) tasks = [this.fallback(transcript)];
    return { transcript, via, tasks: tasks.map((t) => this.create(t)) };
  }

  private lists() {
    return (this.repo.db.prepare(`SELECT l.id, l.name, l.system_key,
        (SELECT group_concat(title, ' | ') FROM (SELECT title FROM tasks t WHERE t.list_id = l.id AND t.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 6)) AS examples
      FROM lists l WHERE l.deleted_at IS NULL ORDER BY l.ord`).all() as any[]);
  }

  private async classify(transcript: string): Promise<VoiceTask[]> {
    const { integration, secrets } = await loadIntegration(this.store, undefined, ['claude_code']);
    const lists = this.lists();
    const now = new Date();
    const prompt = [
      'Transforme o ditado abaixo em tarefas para um app de tarefas. Responda APENAS com JSON válido, sem texto antes ou depois, no formato:',
      '{"tasks":[{"title":"...","list_id":"<id de uma das listas>","due_date":"YYYY-MM-DD"|null,"due_time":"HH:MM"|null,"priority":0}]}',
      'Regras:',
      '- Normalmente é UMA tarefa; só separe em várias se o ditado listar coisas claramente diferentes.',
      '- "title": curto, no imperativo, em português, sem a data/hora e sem o nome da lista.',
      '- "list_id": escolha a lista que melhor combina pelo assunto (use os exemplos de cada lista). Se nenhuma servir, use a Inbox.',
      '- Datas relativas ("amanhã", "sexta", "semana que vem") a partir de hoje. Sem data mencionada → null.',
      '- "priority": 0 normal, 1 baixa, 2 média, 3 alta/urgente.',
      `Hoje é ${WEEK[now.getDay()]}, ${ymd(now)}, ${pad(now.getHours())}:${pad(now.getMinutes())}.`,
      'Listas:',
      ...lists.map((l) => `- id=${l.id} | ${l.name}${l.system_key === 'inbox' ? ' (Inbox, padrão)' : ''}${l.examples ? ` | exemplos: ${String(l.examples).slice(0, 300)}` : ''}`),
      '',
      `Ditado: """${transcript}"""`,
    ].join('\n');
    const r = await runAgentCli({ agent: 'claude_code', integration, secrets, prompt, maxTurns: 1, allowedTools: '', permissionMode: 'default', cwd: process.env.HOME });
    const m = r.text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('resposta sem JSON');
    const parsed = JSON.parse(m[0]);
    const ids = new Set(lists.map((l) => l.id));
    return (Array.isArray(parsed.tasks) ? parsed.tasks : []).filter((t: any) => t && typeof t.title === 'string' && t.title.trim()).slice(0, 10).map((t: any) => ({
      title: t.title.trim(),
      list_id: ids.has(t.list_id) ? t.list_id : null,
      due_date: /^\d{4}-\d{2}-\d{2}$/.test(t.due_date ?? '') ? t.due_date : null,
      due_time: /^\d{2}:\d{2}$/.test(t.due_time ?? '') ? t.due_time : null,
      priority: [0, 1, 2, 3].includes(t.priority) ? t.priority : 0,
    }));
  }

  private fallback(text: string): VoiceTask {
    const at = parseWhen(text, new Date());
    return { title: text.length > 120 ? text.slice(0, 117) + '…' : text, list_id: null, due_date: at ? ymd(at) : null, due_time: at && /\d{1,2}(h|:\d{2})/i.test(text) ? `${pad(at.getHours())}:${pad(at.getMinutes())}` : null, priority: 0 };
  }

  private create(t: VoiceTask) {
    const task = this.brain.createTask({ title: t.title, listId: t.list_id, due: t.due_date, priority: t.priority });
    if (t.due_time && t.due_date) {
      const remindAt = new Date(`${t.due_date}T${t.due_time}:00`);
      this.repo.tx(() => {
        this.repo.upsert('tasks', task.id, { due_time: t.due_time });
        if (remindAt.getTime() > Date.now()) this.repo.upsert('reminders', uuidv7(), { target_type: 'task', target_id: task.id, title: t.title, remind_at: remindAt.toISOString(), status: 'pending', created_at: new Date().toISOString() });
      });
    }
    const list = task.list_id ? this.repo.get('lists', task.list_id) as any : null;
    return { ...this.brain.getTask(task.id), list_name: list?.name ?? null };
  }
}
