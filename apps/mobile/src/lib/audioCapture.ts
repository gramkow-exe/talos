// Saves a finished recording: moves the file into the app's documents, creates a note
// "Áudio <data hora>" with an audio block → attachment row (kind 'audio'), and queues the upload.
import { File } from 'expo-file-system';
import { keyBetween, upsert, uuidv7 } from '@talos/core';
import { applyLocal } from './mutate';
import { localAttachmentFile, queueUpload } from './uploads';
import { scheduleSync } from './sync';

const pad = (n: number) => String(n).padStart(2, '0');

export function saveRecording(uri: string, durationMs: number): string {
  const attId = uuidv7();
  const src = new File(uri);
  const ext = (uri.split('.').pop() || 'm4a').toLowerCase();
  const dest = localAttachmentFile(attId, ext);
  src.moveSync(dest);
  const now = new Date();
  const title = `Áudio ${pad(now.getDate())}/${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const noteId = uuidv7();
  const mime = ext === 'm4a' || ext === 'mp4' ? 'audio/mp4' : ext === 'wav' ? 'audio/wav' : ext === '3gp' ? 'audio/3gpp' : 'audio/mpeg';
  applyLocal([
    upsert('notes', noteId, { kind: 'note', title, folder_id: null }),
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
