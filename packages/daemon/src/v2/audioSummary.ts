// Built-in automation "Áudios → transcrição + resumo": every audio item (a note with kind 'audio') recorded on
// any device gets a whisper transcript (Transcriber) and then a bullet-point summary from Claude Code, run on
// the Mac. It is a status-driven queue, so recordings made offline are processed as soon as they sync and
// finish uploading, and anything missed while the Mac was off or the automation was paused is picked up later.
// If the note still has its default "Áudio <data>" name, Claude also gives it a short title.
import type { Store } from '../store.ts';
import type { DataRepo } from './repo.ts';
import { loadIntegration } from '../integrations/index.ts';
import { runAgentCli } from '../agents.ts';
import { log } from '../log.ts';

export const AUDIO_SUMMARY_ID = 'builtin:audio-summary';
const SETTING = 'automation.audioSummary';
const MAX_ATTEMPTS = 3;

interface State { enabled: boolean; last: { status: string; at: string; error: string | null } | null; processed: number }

export class AudioSummaries {
  private store: Store; private repo: DataRepo;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  private failures = new Map<string, { n: number; at: number }>();
  constructor(store: Store, repo: DataRepo) { this.store = store; this.repo = repo; }

  state(): State { return { enabled: true, last: null, processed: 0, ...this.store.getSetting<Partial<State>>(SETTING, {}) }; }
  private save(patch: Partial<State>) { this.store.setSetting(SETTING, { ...this.state(), ...patch }); }
  setEnabled(enabled: boolean) { this.save({ enabled }); if (enabled) this.kick(); }

  start(intervalMs = 30_000) {
    this.timer = setInterval(() => this.kick(), intervalMs); this.timer.unref();
    setTimeout(() => this.kick(), 8_000).unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); }
  kick() { this.tick().catch((e) => log.warn('resumo de áudio', e.message)); }

  /** Audio items still waiting for a summary (any transcript state). */
  pending(): number {
    return (this.repo.db.prepare(`SELECT count(*) AS n FROM attachments a JOIN notes n ON n.id = a.owner_id
      WHERE a.kind = 'audio' AND a.owner_type = 'note' AND a.deleted_at IS NULL AND n.deleted_at IS NULL
      AND (a.summary_status IS NULL OR a.summary_status IN ('pending', 'running', 'error'))`).get() as any).n;
  }

  async tick(force = false) {
    if (this.busy || (!force && !this.state().enabled)) return;
    this.busy = true;
    try {
      const rows = this.repo.db.prepare(`SELECT a.*, n.title AS note_title FROM attachments a JOIN notes n ON n.id = a.owner_id
        WHERE a.kind = 'audio' AND a.owner_type = 'note' AND a.deleted_at IS NULL AND n.deleted_at IS NULL
        AND a.transcript_status = 'done' AND (a.summary_status IS NULL OR a.summary_status IN ('pending', 'running', 'error'))
        ORDER BY a.created_at LIMIT 10`).all() as any[];
      for (const a of rows) {
        const f = this.failures.get(a.id);
        if (a.summary_status === 'error' && !force && (!f || f.n >= MAX_ATTEMPTS || Date.now() - f.at < f.n * 5 * 60_000)) continue;
        const transcript = String(a.transcript ?? '').trim();
        if (!transcript) { this.repo.upsert('attachments', a.id, { summary: null, summary_status: 'empty' }); continue; }
        this.repo.upsert('attachments', a.id, { summary_status: 'running' });
        try {
          const r = await this.summarize(transcript, a.note_title);
          this.repo.tx(() => {
            this.repo.upsert('attachments', a.id, { summary: r.summary, summary_status: 'done' });
            if (r.title && /^Áudio( |$)/.test(String(a.note_title ?? '')) ) this.repo.upsert('notes', a.owner_id, { title: r.title });
          });
          this.failures.delete(a.id);
          this.save({ last: { status: 'success', at: new Date().toISOString(), error: null }, processed: this.state().processed + 1 });
          log.info(`resumo de áudio gerado: ${r.title ?? a.note_title}`);
        } catch (e: any) {
          this.failures.set(a.id, { n: (f?.n ?? 0) + 1, at: Date.now() });
          this.repo.upsert('attachments', a.id, { summary_status: 'error' });
          this.save({ last: { status: 'error', at: new Date().toISOString(), error: e.message } });
          log.warn(`falha ao resumir áudio ${a.id}: ${e.message}`);
        }
      }
    } finally { this.busy = false; }
  }

  private async summarize(transcript: string, currentTitle: string | null): Promise<{ summary: string; title: string | null }> {
    const { integration, secrets } = await loadIntegration(this.store, undefined, ['claude_code']);
    const prompt = [
      'Resuma a transcrição de um áudio gravado por mim. Responda APENAS com JSON válido, sem texto antes ou depois, no formato:',
      '{"title":"...","topics":["...","..."]}',
      'Regras:',
      '- "topics": de 1 a 10 tópicos curtos em português, na ordem em que aparecem; cada um é uma ideia, decisão, pendência ou dado importante (nomes, datas, valores).',
      '- Se houver tarefas/pendências, comece o tópico com "Pendência:".',
      '- Não invente nada que não esteja na transcrição. Áudio muito curto → um único tópico.',
      '- "title": título curto (até 6 palavras) que descreva o assunto, sem data.',
      currentTitle ? `Nome atual do áudio: ${currentTitle}` : '',
      '',
      `Transcrição: """${transcript.slice(0, 60_000)}"""`,
    ].filter((l) => l !== '').join('\n');
    const r = await runAgentCli({ agent: 'claude_code', integration, secrets, prompt, maxTurns: 1, allowedTools: '', permissionMode: 'default', cwd: process.env.HOME });
    const m = r.text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('resposta sem JSON');
    const parsed = JSON.parse(m[0]);
    const topics = (Array.isArray(parsed.topics) ? parsed.topics : []).map((x: any) => String(x).trim()).filter(Boolean).slice(0, 12);
    if (!topics.length) throw new Error('resumo vazio');
    const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 80) : null;
    return { summary: topics.map((x: string) => `- ${x.replace(/^[-•*]\s*/, '')}`).join('\n'), title };
  }

  /** The automation as the phone's Automação tab shows it. */
  summary() {
    const s = this.state();
    return {
      id: AUDIO_SUMMARY_ID, kind: 'system' as const, name: 'Resumo de áudios',
      description: 'Sempre que você grava um áudio, o Mac transcreve (whisper) e gera um resumo em tópicos (Claude). Gravações feitas offline são processadas assim que sincronizam.',
      icon: null, enabled: s.enabled,
      triggers: [{ type: 'builtin.audio', label: 'Ao gravar áudio' }], schedules: [], nextRun: null,
      lastRun: s.last ? { id: '', status: s.last.status, at: s.last.at, error: s.last.error } : null,
      pending: this.pending(), processed: s.processed,
    };
  }
}
