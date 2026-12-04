// Resumable chunked uploads of local files (audio notes, images) to the Mac: 1 MB chunks at an offset,
// then `complete` with the sha256. Runs inside each sync cycle (after the attachment row was pushed).
import { File, Directory, Paths } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { all, run, type Row } from './db';
import { api, apiFetch, HttpError } from './api';
import { bump } from './store';

const CHUNK = 1024 * 1024;

export const attachmentsDir = () => {
  const d = new Directory(Paths.document, 'attachments');
  if (!d.exists) d.create({ intermediates: true });
  return d;
};
export const localAttachmentFile = (id: string, ext = 'm4a') => new File(attachmentsDir(), `${id}.${ext}`);

/** Local copy of an attachment if this phone has it (it recorded/picked the file). */
export function localAttachmentUri(id: string): string | null {
  const r = all<Row>('SELECT path FROM uploads WHERE attachment_id = ?', id)[0];
  if (!r) return null;
  const f = new File(r.path);
  return f.exists ? f.uri : null;
}

export function queueUpload(attachmentId: string, file: File, mime: string) {
  run(`INSERT OR REPLACE INTO uploads (attachment_id, path, size, mime, status, attempts, updated_at) VALUES (?, ?, ?, ?, 'pending', 0, ?)`,
    attachmentId, file.uri, file.size ?? 0, mime, new Date().toISOString());
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

async function uploadOne(u: Row) {
  const file = new File(u.path);
  if (!file.exists) { run(`UPDATE uploads SET status = 'missing', error = 'arquivo local não existe' WHERE attachment_id = ?`, u.attachment_id); return; }
  let sha = u.sha256 as string | null;
  if (!sha) {
    sha = hex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, await file.bytes()));
    run('UPDATE uploads SET sha256 = ? WHERE attachment_id = ?', sha, u.attachment_id);
  }
  const size = file.size ?? 0;
  const status = await api<{ received: number; attachment: Row | null }>(`/v2/files/${u.attachment_id}/status`);
  let offset = status.received ?? 0;
  if (status.attachment?.upload_status === 'done' && offset >= size) { run(`UPDATE uploads SET status = 'done' WHERE attachment_id = ?`, u.attachment_id); return; }
  if (offset < size) {
    const h = file.open();
    try {
      while (offset < size) {
        h.offset = offset;
        const bytes = await h.readBytes(Math.min(CHUNK, size - offset));
        const res = await apiFetch(`/v2/files/${u.attachment_id}?offset=${offset}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes as any,
        }, 60_000);
        const body = await res.json().catch(() => ({}));
        if (res.status === 409 && typeof body.expected === 'number') { offset = body.expected; continue; }
        if (res.status === 409) break; // already complete on the Mac
        if (!res.ok) throw new HttpError(res.status, body);
        offset = body.received;
      }
    } finally { h.close(); }
  }
  try {
    await api(`/v2/files/${u.attachment_id}/complete`, { body: { sha256: sha } });
  } catch (e) {
    // 422 = checksum mismatch: the Mac dropped the partial file; start over next time.
    if (e instanceof HttpError && e.status === 422) { run('UPDATE uploads SET sha256 = NULL, attempts = attempts + 1 WHERE attachment_id = ?', u.attachment_id); return; }
    throw e;
  }
  run(`UPDATE uploads SET status = 'done', error = NULL, updated_at = ? WHERE attachment_id = ?`, new Date().toISOString(), u.attachment_id);
}

let busy = false;
export async function runUploads() {
  if (busy) return;
  busy = true;
  try {
    // Only after the attachment row reached the Mac (no pending outbox entry for it).
    const pending = all<Row>(`SELECT * FROM uploads WHERE status = 'pending' AND attempts < 10
      AND attachment_id NOT IN (SELECT id FROM outbox WHERE "table" = 'attachments') ORDER BY updated_at`);
    for (const u of pending) {
      try { await uploadOne(u); }
      catch (e: any) {
        run('UPDATE uploads SET error = ?, attempts = attempts + ? WHERE attachment_id = ?', String(e?.message ?? e), e instanceof HttpError ? 1 : 0, u.attachment_id);
        throw e;
      }
    }
    if (pending.length) bump(['uploads']);
  } finally { busy = false; }
}
