// Saves a finished recording: moves the file into the app's documents, creates an audio item (a note with
// kind 'audio', "Áudio <data hora>", renameable and fileable in folders) with an audio block → attachment
// row (kind 'audio'), and queues the upload. `saveVoiceClip` keeps just the attachment (voice → task).
import { File } from 'expo-file-system';
import { keyBetween, upsert, uuidv7 } from '@talos/core';
import { applyLocal } from './mutate';
import { localAttachmentFile, queueUpload } from './uploads';
import { scheduleSync } from './sync';

const pad = (n: number) => String(n).padStart(2, '0');

function moveIntoApp(uri: string, attId: string) {
  const src = new File(uri);
  const ext = (uri.split('.').pop() || 'm4a').toLowerCase();
  const dest = localAttachmentFile(attId, ext);
  src.moveSync(dest);
  const mime = ext === 'm4a' || ext === 'mp4' ? 'audio/mp4' : ext === 'wav' ? 'audio/wav' : ext === '3gp' ? 'audio/3gpp' : 'audio/mpeg';
  return { dest, ext, mime };
}

/** Audio for "tarefa por voz": an attachment without a note, uploaded right away. */
export function saveVoiceClip(uri: string, durationMs: number): string {
  const attId = uuidv7();
  const { dest, ext, mime } = moveIntoApp(uri, attId);
  applyLocal([upsert('attachments', attId, {
    owner_type: 'voice_task', owner_id: null, kind: 'audio', filename: `tarefa-por-voz.${ext}`, mime,
    size: dest.size ?? 0, duration_ms: Math.round(durationMs), upload_status: 'pending', transcript_status: null,
  })]);
  queueUpload(attId, dest, mime);
  return attId;
}

/** Turns a voice clip that couldn't be processed into a regular audio item, so nothing is lost. */
export function voiceClipToAudio(attId: string, title: string): string {
  const noteId = uuidv7();
  applyLocal([
    upsert('notes', noteId, { kind: 'audio', title, folder_id: null }),
    upsert('attachments', attId, { owner_type: 'note', owner_id: noteId }),
    upsert('blocks', uuidv7(), { note_id: noteId, parent_id: null, ord: keyBetween(null, null), type: 'audio', content: {}, ref_type: 'attachment', ref_id: attId }),
  ]);
  scheduleSync(300);
  return noteId;
}

export function saveRecording(uri: string, durationMs: number, opts: { title?: string; folderId?: string | null } = {}): string {
  const attId = uuidv7();
  const { dest, ext, mime } = moveIntoApp(uri, attId);
  const now = new Date();
  const title = opts.title?.trim() || `Áudio ${pad(now.getDate())}/${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const noteId = uuidv7();
  applyLocal([
    upsert('notes', noteId, { kind: 'audio', title, folder_id: opts.folderId ?? null }),
    upsert('attachments', attId, {
      owner_type: 'note', owner_id: noteId, kind: 'audio', filename: `${title.replace(/[/:]/g, '-')}.${ext}`, mime,
      size: dest.size ?? 0, duration_ms: Math.round(durationMs), upload_status: 'pending', transcript_status: null,
    }),
    upsert('blocks', uuidv7(), { note_id: noteId, parent_id: null, ord: keyBetween(null, null), type: 'audio', content: {}, ref_type: 'attachment', ref_id: attId }),
  ]);
  queueUpload(attId, dest, mime);
  scheduleSync(300);
  return noteId;
}
