// "Tarefa por voz": upload the clip to the Mac, which transcribes it (whisper) and asks Claude Code to
// turn it into task(s) in the right list. Needs the Mac reachable; otherwise the clip is kept as an audio item.
import { api } from './api';
import { one } from './db';
import { syncNow } from './sync';

export interface VoiceTaskResult { transcript: string; via: 'claude' | 'parser'; tasks: { id: string; title: string; list_name: string | null; due_date: string | null; due_time: string | null; priority: number }[] }

export async function processVoiceTask(attachmentId: string): Promise<VoiceTaskResult> {
  // Push the attachment row and upload the file (sync does both), then make sure the upload finished.
  await syncNow();
  const u = one<{ status: string; error: string | null }>('SELECT status, error FROM uploads WHERE attachment_id = ?', attachmentId);
  if (u && u.status !== 'done') {
    await syncNow();
    const again = one<{ status: string; error: string | null }>('SELECT status, error FROM uploads WHERE attachment_id = ?', attachmentId);
    if (again && again.status !== 'done') throw new Error(again.error || 'Não consegui enviar o áudio para o Mac');
  }
  const r = await api<VoiceTaskResult>('/v2/voice-task', { body: { attachmentId }, timeoutMs: 180_000 });
  syncNow().catch(() => {});
  return r;
}
