// Local transcription of audio attachments with whisper.cpp (`brew install whisper-cpp`) and a ggml
// model in DATA_DIR/models. Audio is converted to 16 kHz WAV with macOS's built-in `afconvert`.
// Without the tools, attachments are marked `unavailable` and retried when they appear.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { DATA_DIR } from '../paths.ts';
import { log } from '../log.ts';
import { richPath } from '../proc.ts';
import { filePath } from './files.ts';
import type { DataRepo } from './repo.ts';

const run = promisify(execFile);
export const MODELS_DIR = join(DATA_DIR, 'models');

export function whisperBinary(): string | null {
  for (const dir of richPath().split(':')) for (const name of ['whisper-cli', 'whisper-cpp', 'whisper']) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}
export function whisperModel(): string | null {
  if (!existsSync(MODELS_DIR)) return null;
  const models = readdirSync(MODELS_DIR).filter((f) => /^ggml-.*\.bin$/.test(f));
  // Prefer the most accurate model available.
  const rank = (f: string) => ['large-v3-turbo', 'large', 'medium', 'small', 'base', 'tiny'].findIndex((k) => f.includes(k));
  models.sort((a, b) => (rank(a) < 0 ? 99 : rank(a)) - (rank(b) < 0 ? 99 : rank(b)));
  return models[0] ? join(MODELS_DIR, models[0]) : null;
}

export class Transcriber {
  private repo: DataRepo;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  /** Called after each finished transcript (the audio summary automation chains on it). */
  onTranscribed: (attachmentId: string) => void = () => {};
  constructor(repo: DataRepo) { this.repo = repo; }

  start(intervalMs = 30_000) {
    const tick = () => this.tick().catch((e) => log.warn('transcrição', e.message));
    this.timer = setInterval(tick, intervalMs); this.timer.unref();
    setTimeout(tick, 5_000).unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); }
  available() { return { binary: whisperBinary(), model: whisperModel() }; }

  /** Transcribes pending audio attachments, one at a time. */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const { binary, model } = this.available();
      const pending = this.repo.db.prepare(`SELECT * FROM attachments WHERE kind = 'audio' AND deleted_at IS NULL AND upload_status = 'done'
        AND (transcript_status IS NULL OR transcript_status = 'pending' OR (transcript_status = 'unavailable' AND ? = 1)) ORDER BY created_at LIMIT 5`).all(binary && model ? 1 : 0) as any[];
      for (const a of pending) {
        if (!binary || !model) { if (a.transcript_status !== 'unavailable') this.repo.upsert('attachments', a.id, { transcript_status: 'unavailable' }); continue; }
        if (!existsSync(filePath(a.id))) continue;
        this.repo.upsert('attachments', a.id, { transcript_status: 'running' });
        try {
          const text = await transcribe(binary, model, filePath(a.id));
          this.repo.upsert('attachments', a.id, { transcript: text, transcript_status: 'done' });
          log.info(`áudio transcrito: ${a.filename} (${text.length} caracteres)`);
          this.onTranscribed(a.id);
        } catch (e: any) {
          this.repo.upsert('attachments', a.id, { transcript_status: 'error' });
          log.warn(`falha ao transcrever ${a.filename}: ${e.message}`);
        }
      }
    } finally { this.busy = false; }
  }
}

export async function transcribe(binary: string, model: string, input: string, lang = 'pt'): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'talos-asr-'));
  try {
    const wav = join(dir, 'in.wav');
    await run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', input, wav], { timeout: 120_000 });
    const out = join(dir, 'out');
    await run(binary, ['-m', model, '-l', lang, '-f', wav, '-otxt', '-of', out, '-np'], { timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    return readFileSync(out + '.txt', 'utf8').replace(/\s+\n/g, '\n').trim();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
