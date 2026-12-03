// Sync protocol between the Mac (source of truth) and offline-first devices.
//   push: the device sends queued mutations (idempotent by `mid`), each with its own HLC.
//   pull: the device asks for every row whose `seq` is greater than the last one it saw.
import { SYNCED_TABLES, type Mutation } from '@talos/core';
import type { DataRepo, ApplyResult } from './repo.ts';
import { SyncError } from './repo.ts';

export interface PullResult { changes: { table: string; row: Record<string, any> }[]; seq: number; more: boolean; serverSeq: number }

export const MAX_PUSH = 2000;

export function push(repo: DataRepo, deviceId: string, mutations: Mutation[]): { applied: string[]; skipped: string[]; results: ApplyResult[]; seq: number } {
  if (!Array.isArray(mutations)) throw new SyncError('mutations deve ser uma lista');
  if (mutations.length > MAX_PUSH) throw new SyncError(`no máximo ${MAX_PUSH} mutações por envio`);
  const applied: string[] = [], skipped: string[] = [], results: ApplyResult[] = [];
  repo.tx(() => {
    const seen = repo.db.prepare('SELECT 1 FROM applied_mutations WHERE id = ?');
    const mark = repo.db.prepare('INSERT INTO applied_mutations (id, device_id, applied_at) VALUES (?, ?, ?)');
    const now = new Date().toISOString();
    for (const m of mutations) {
      if (!m?.mid) throw new SyncError('mutação sem mid');
      if (seen.get(m.mid)) { skipped.push(m.mid); continue; }
      results.push(repo.apply(m));
      mark.run(m.mid, deviceId, now);
      applied.push(m.mid);
    }
  });
  return { applied, skipped, results, seq: repo.currentSeq() };
}

export function pull(repo: DataRepo, since: number, limit = 1000, tables: readonly string[] = SYNCED_TABLES): PullResult {
  limit = Math.max(1, Math.min(limit, 5000));
  const rows: { table: string; row: Record<string, any> }[] = [];
  for (const t of tables) {
    if (!(SYNCED_TABLES as readonly string[]).includes(t)) throw new SyncError(`tabela não sincronizável: ${t}`);
    for (const row of repo.db.prepare(`SELECT * FROM ${t} WHERE seq > ? ORDER BY seq LIMIT ?`).all(since, limit + 1) as any[]) rows.push({ table: t, row: { ...row } });
  }
  rows.sort((a, b) => a.row.seq - b.row.seq);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const serverSeq = repo.currentSeq();
  return { changes: page, seq: page.length ? page[page.length - 1].row.seq : Math.max(since, more ? since : serverSeq), more, serverSeq };
}

/** Removes idempotency records older than `days` (devices retry for minutes, not months). */
export function pruneAppliedMutations(repo: DataRepo, days = 30) {
  repo.db.prepare('DELETE FROM applied_mutations WHERE applied_at < ?').run(new Date(Date.now() - days * 86400_000).toISOString());
}
