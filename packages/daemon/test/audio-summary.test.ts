import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDbV2 } from '../src/v2/db.ts';
import { DataRepo } from '../src/v2/repo.ts';
import { StoreV2 } from '../src/v2/store.ts';
import { AudioSummaries, AUDIO_SUMMARY_ID } from '../src/v2/audioSummary.ts';

const setup = () => {
  const db = openDbV2(join(mkdtempSync(join(tmpdir(), 'talos-audio-')), 'v2.db'));
  const repo = new DataRepo(db, 'mac');
  const store = new StoreV2(db, repo);
  const audio = (id: string, fields: Record<string, any>) => {
    repo.upsert('notes', `n-${id}`, { kind: 'audio', title: 'Áudio 04/12 09:50' });
    repo.upsert('attachments', id, { owner_type: 'note', owner_id: `n-${id}`, kind: 'audio', filename: `${id}.m4a`, ...fields });
  };
  return { repo, store, audio, s: new AudioSummaries(store as any, repo) };
};

test('audio summary: queue counts recordings not yet summarised, including ones still uploading (offline)', async () => {
  const { s, audio } = setup();
  audio('a1', { upload_status: 'pending' });                         // recorded offline, not synced yet
  audio('a2', { transcript_status: 'done', transcript: 'oi' });      // waiting for the summary
  audio('a3', { transcript_status: 'done', transcript: 'x', summary: '- x', summary_status: 'done' });
  assert.equal(s.pending(), 2);
  const sum = s.summary();
  assert.equal(sum.id, AUDIO_SUMMARY_ID);
  assert.equal(sum.kind, 'system');
  assert.equal(sum.enabled, true);
  assert.equal(sum.pending, 2);
});

test('audio summary: paused automation does nothing; empty transcript is marked without calling Claude', async () => {
  const { s, audio, repo } = setup();
  audio('e1', { transcript_status: 'done', transcript: '   ' });
  s.setEnabled(false);
  await s.tick();
  assert.equal((repo.get('attachments', 'e1') as any).summary_status, null);
  s.setEnabled(true);
  await s.tick();
  assert.equal((repo.get('attachments', 'e1') as any).summary_status, 'empty');
  assert.equal(s.pending(), 0);
  assert.equal(s.state().enabled, true);
});
