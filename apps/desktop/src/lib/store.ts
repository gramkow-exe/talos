// In-memory replica of the synced tables. The desktop runs on the same Mac as the daemon, so it
// pulls everything once (the dataset is small), then follows `data.changed` events. Writes go
// through /v2/mutate (the daemon stamps them with the Mac's clock) and are applied optimistically.
import { useMemo, useSyncExternalStore } from 'react';
import { SYNCED_TABLES, uuidv7, type Mutation } from '@talos/core';
import { get, post, onEvent } from './api.ts';

export type Row = Record<string, any> & { id: string; created_at: string; updated_at: string; deleted_at: string | null };
type Table = Map<string, Row>;

const tables = new Map<string, Table>(SYNCED_TABLES.map((t) => [t, new Map()]));
let lastSeq = 0;
let version = 0;
let status: 'loading' | 'ready' | 'error' = 'loading';
let lastError = '';
const subs = new Set<() => void>();
const bump = () => { version++; subs.forEach((f) => f()); };

function applyRow(table: string, row: Row) {
  const t = tables.get(table);
  if (!t) return;
  t.set(row.id, row);
}

let pulling: Promise<void> | null = null;
let again = false;
export function pullNow(): Promise<void> {
  if (pulling) { again = true; return pulling; }
  pulling = (async () => {
    try {
      do {
        again = false;
        for (;;) {
          const r = await get<{ changes: { table: string; row: Row }[]; seq: number; more: boolean }>(`/v2/sync/pull?since=${lastSeq}&limit=2000`);
          for (const c of r.changes) applyRow(c.table, c.row);
          lastSeq = Math.max(lastSeq, r.seq);
          if (r.changes.length) bump();
          if (!r.more) break;
        }
      } while (again);
      if (status !== 'ready') { status = 'ready'; bump(); }
    } catch (e: any) {
      lastError = e?.message ?? String(e);
      if (status === 'loading') { status = 'error'; bump(); }
    } finally { pulling = null; }
  })();
  return pulling;
}

let started = false;
export function startReplica() {
  if (started) return;
  started = true;
  pullNow();
  let timer: any;
  onEvent((e) => {
    if (e.type === 'data.changed' || e.type === 'connected') { clearTimeout(timer); timer = setTimeout(pullNow, 60); }
  });
  setInterval(pullNow, 60_000);
}

/** Apply locally, send to the daemon, then pull the authoritative rows (seq, clocks). */
export async function mutate(ms: Mutation[]): Promise<void> {
  if (!ms.length) return;
  const now = new Date().toISOString();
  for (const m of ms) {
    const t = tables.get(m.table);
    if (!t) continue;
    const prev = t.get(m.id);
    if (m.op === 'delete') { if (prev) t.set(m.id, { ...prev, deleted_at: now }); continue; }
    t.set(m.id, { ...(prev ?? { id: m.id, created_at: now, clocks: '{}', seq: 0 }), ...m.fields, updated_at: now, deleted_at: null } as Row);
  }
  bump();
  try {
    await post('/v2/mutate', { mutations: ms.map((m) => ({ ...m, mid: m.mid || uuidv7() })) });
  } finally {
    await pullNow();
  }
}

// ── reading ──────────────────────────────────────────────────────────────
export function rows<T extends Row = Row>(table: string, includeDeleted = false): T[] {
  const out: T[] = [];
  for (const r of tables.get(table)?.values() ?? []) if (includeDeleted || !r.deleted_at) out.push(r as T);
  return out;
}
export function byId<T extends Row = Row>(table: string, id: string | null | undefined): T | undefined {
  if (!id) return undefined;
  const r = tables.get(table)?.get(id);
  return r && !r.deleted_at ? (r as T) : undefined;
}
export const ordCmp = (a: { ord?: string }, b: { ord?: string }) => ((a.ord ?? '') < (b.ord ?? '') ? -1 : (a.ord ?? '') > (b.ord ?? '') ? 1 : 0);

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** Re-renders when any replicated row changes; `select` runs again only then. */
export function useData<T>(select: () => T, deps: unknown[] = []): T {
  const v = useSyncExternalStore(subscribe, () => version);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(select, [v, ...deps]);
}
export function useReplicaStatus() {
  useSyncExternalStore(subscribe, () => version);
  return { status, error: lastError };
}
export const json = <T,>(s: unknown, fallback: T): T => { if (typeof s !== 'string') return (s as T) ?? fallback; try { return JSON.parse(s) as T; } catch { return fallback; } };
/** `updated_at` is an HLC ("<13-digit ms>-<counter>-<node>"); returns it as an ISO date. */
export function hlcIso(hlc: string | null | undefined): string {
  if (!hlc) return new Date(0).toISOString();
  const m = /^(\d{13})/.exec(hlc);
  return m ? new Date(Number(m[1])).toISOString() : hlc;
}
