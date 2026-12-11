// Binary storage for attachments (audio, images, files). Uploads are resumable: the client sends
// chunks at an offset, then completes with the sha256; the file lands in DATA_DIR/files/<id>.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, openSync, writeSync, closeSync, statSync, renameSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from '../paths.ts';
import { richPath } from '../proc.ts';

const runFile = promisify(execFile);

export const FILES_DIR = join(DATA_DIR, 'files');
export const MAX_FILE = 512 * 1024 * 1024;
const safeId = (id: string) => { if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id)) throw Object.assign(new Error('id de arquivo inválido'), { status: 400 }); return id; };

export const filePath = (id: string) => join(FILES_DIR, safeId(id));
const partPath = (id: string) => join(FILES_DIR, safeId(id) + '.part');

export function uploadedBytes(id: string): number {
  if (existsSync(filePath(id))) return statSync(filePath(id)).size;
  return existsSync(partPath(id)) ? statSync(partPath(id)).size : 0;
}

/** Writes a chunk at `offset`. Offsets must be contiguous (offset == bytes already received). */
export function writeChunk(id: string, offset: number, data: Buffer): number {
  mkdirSync(FILES_DIR, { recursive: true });
  if (existsSync(filePath(id))) throw Object.assign(new Error('arquivo já concluído'), { status: 409 });
  const have = uploadedBytes(id);
  if (offset !== have) throw Object.assign(new Error(`offset esperado ${have}`), { status: 409, expected: have });
  if (have + data.length > MAX_FILE) throw Object.assign(new Error('arquivo grande demais'), { status: 413 });
  const fd = openSync(partPath(id), 'a');
  try { writeSync(fd, data); } finally { closeSync(fd); }
  return have + data.length;
}

export function completeUpload(id: string, sha256?: string): { size: number; sha256: string } {
  const p = partPath(id);
  if (!existsSync(p)) {
    if (existsSync(filePath(id))) return { size: statSync(filePath(id)).size, sha256: createHash('sha256').update(readFileSync(filePath(id))).digest('hex') };
    throw Object.assign(new Error('nenhum envio em andamento'), { status: 404 });
  }
  const digest = createHash('sha256').update(readFileSync(p)).digest('hex');
  if (sha256 && sha256.toLowerCase() !== digest) { rmSync(p); throw Object.assign(new Error('sha256 não confere; envie de novo'), { status: 422 }); }
  renameSync(p, filePath(id));
  return { size: statSync(filePath(id)).size, sha256: digest };
}

export function readStream(id: string) {
  const p = filePath(id);
  if (!existsSync(p)) throw Object.assign(new Error('arquivo não encontrado'), { status: 404 });
  return { stream: createReadStream(p), size: statSync(p).size };
}

/**
 * Rewrites a fragmented MP4/M4A recording as a regular one (stream copy, no re-encoding).
 * WebKit's MediaRecorder (Mac app, iPhone) can emit fragmented MP4: players and `afconvert` then read only the
 * first fragment (~1 s), so the audio looked 1 s long and transcripts were cut. Needs ffmpeg (`brew install ffmpeg`);
 * without it the file is left as is. Returns the new size/sha256 when the file changed.
 */
export async function normalizeAudio(id: string, mime: string | null | undefined): Promise<{ size: number; sha256: string } | null> {
  if (!/mp4|m4a|aac|quicktime/i.test(mime ?? '')) return null;
  const ffmpeg = ffmpegBinary(); if (!ffmpeg) return null;
  const src = filePath(id); const tmp = `${src}.remux.m4a`;
  try {
    await runFile(ffmpeg, ['-y', '-v', 'error', '-i', src, '-c', 'copy', '-movflags', '+faststart', tmp], { timeout: 120_000 });
    if (!existsSync(tmp) || statSync(tmp).size === 0) return null;
    renameSync(tmp, src);
    return { size: statSync(src).size, sha256: createHash('sha256').update(readFileSync(src)).digest('hex') };
  } catch {
    rmSync(tmp, { force: true });
    return null;
  }
}

export function ffmpegBinary(): string | null {
  for (const dir of richPath().split(':')) { const p = join(dir, 'ffmpeg'); if (existsSync(p)) return p; }
  return null;
}
