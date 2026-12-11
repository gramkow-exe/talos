// Fragmented MP4 from WebKit's MediaRecorder must come out as a regular file with the full duration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.TALOS_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'talos-audio-'));
const { filePath, ffmpegBinary, normalizeAudio, FILES_DIR } = await import('../src/v2/files.ts');

const duration = (p: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { encoding: 'utf8' }));

test('normalizeAudio turns a fragmented m4a into a regular one with the whole duration', { skip: !ffmpegBinary() && 'ffmpeg ausente' }, async () => {
  mkdirSync(FILES_DIR, { recursive: true });
  const id = 'frag-test';
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:a', 'aac',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mp4', filePath(id)]);
  const r = await normalizeAudio(id, 'audio/mp4; codecs=mp4a.40.2');
  assert.ok(r, 'remuxed');
  assert.equal(r!.size, statSync(filePath(id)).size);
  assert.match(r!.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(duration(filePath(id)) - 6) < 0.2);
  // afconvert (used for transcription) must now see the whole file too.
  const info = execFileSync('afinfo', [filePath(id)], { encoding: 'utf8' });
  assert.ok(Number(info.match(/estimated duration: ([\d.]+)/)![1]) > 5.5, info);
});

test('normalizeAudio leaves non-mp4 audio alone', async () => {
  assert.equal(await normalizeAudio('whatever', 'audio/webm;codecs=opus'), null);
});
