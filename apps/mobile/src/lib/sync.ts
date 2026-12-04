// Sync engine (offline-first). One cycle = push the outbox in batches, run pending uploads, then pull
// pages of changes (`seq > lastSeq`) until `more = false`. Pulled rows never clobber fields that still
// have unsynced local edits. Triggers: start, foreground, local writes (debounced), every 60 s while in
// the foreground, the Mac's WebSocket `data.changed`, and background fetch.
import { AppState, type AppStateStatus } from 'react-native';
import { SYNCED_TABLES } from '@talos/core';
import { all, columns, getState, one, run, setState, tx, type Row } from './db';
import { api, currentBaseUrl, getToken, HttpError, OfflineError } from './api';
import { clock, pendingCount, pendingFields, setWriteHook } from './mutate';
import { bump, createStore } from './store';
import { runUploads } from './uploads';

export type SyncState = 'idle' | 'syncing' | 'offline' | 'error' | 'unpaired';
export const syncStatus = createStore<{ state: SyncState; lastSyncAt: string | null; error: string | null; pending: number; connected: boolean }>({
  state: 'idle', lastSyncAt: null, error: null, pending: 0, connected: false,
});

const SYNCED = new Set<string>(SYNCED_TABLES);
const PUSH_BATCH = 500;
let running: Promise<void> | null = null;
let again = false;
let debounce: ReturnType<typeof setTimeout> | null = null;
let afterSyncHooks: ((tables: Set<string>) => void)[] = [];

export const isPaired = () => !!getToken() && !!getState('deviceId');
export function onAfterSync(fn: (tables: Set<string>) => void) { afterSyncHooks.push(fn); }

async function pushOutbox(): Promise<number> {
  let sent = 0;
  for (;;) {
    const batch = all<Row>('SELECT rowid, * FROM outbox ORDER BY rowid LIMIT ?', PUSH_BATCH);
    if (!batch.length) return sent;
    const mutations = batch.map((r) => ({ mid: r.mid, table: r.table, id: r.id, op: r.op, fields: r.fields ? JSON.parse(r.fields) : undefined, hlc: r.hlc }));
    let done: string[] = [];
    try {
      const res = await api<{ applied: string[]; skipped: string[] }>('/v2/sync/push', { body: { mutations }, timeoutMs: 30_000 });
      done = [...res.applied, ...res.skipped];
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 400) throw e;
      // One bad mutation must not block the queue forever: retry one by one, drop the rejected ones.
      for (const m of mutations) {
        try {
          const res = await api<{ applied: string[]; skipped: string[] }>('/v2/sync/push', { body: { mutations: [m] } });
          done.push(...res.applied, ...res.skipped);
        } catch (e2) {
          if (e2 instanceof HttpError && e2.status === 400) { done.push(m.mid); setState('lastRejected', `${m.table}/${m.id}: ${e2.message}`); }
          else throw e2;
        }
      }
    }
    if (!done.length) return sent;
    tx(() => { for (const mid of done) run('DELETE FROM outbox WHERE mid = ?', mid); });
    sent += done.length;
    syncStatus.set({ pending: pendingCount() });
  }
}

function applyPulled(changes: { table: string; row: Row }[], touched: Set<string>) {
  const c = clock();
  const hasOutbox = pendingCount() > 0;
  tx(() => {
    for (const { table, row } of changes) {
      if (!SYNCED.has(table) || !row?.id) continue;
      if (row.updated_at) c.receive(String(row.updated_at));
      const cols = columns(table);
      const keys = Object.keys(row).filter((k) => cols.has(k));
      const pend = hasOutbox ? pendingFields(table, row.id) : new Set<string>();
      const cur = pend.size ? one<Row>(`SELECT * FROM ${table} WHERE id = ?`, row.id) : null;
      if (!cur) {
        run(`INSERT OR REPLACE INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k] ?? null));
      } else {
        // Keep local unsynced values (and their clocks); take everything else from the Mac.
        let clocks: Row = {};
        try { clocks = JSON.parse(row.clocks || '{}'); } catch { /* ignore */ }
        let local: Row = {};
        try { local = JSON.parse(cur.clocks || '{}'); } catch { /* ignore */ }
        for (const k of pend) if (local[k]) clocks[k] = local[k];
        const set: Row = {};
        for (const k of keys) if (k !== 'id' && !pend.has(k)) set[k] = row[k];
        set.clocks = JSON.stringify(clocks);
        if (String(cur.updated_at) > String(set.updated_at ?? '')) set.updated_at = cur.updated_at;
        const ks = Object.keys(set);
        run(`UPDATE ${table} SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...ks.map((k) => set[k] ?? null), row.id);
      }
      touched.add(table);
    }
  });
}

async function pullAll(touched: Set<string>) {
  let since = Number(getState('lastSeq') ?? 0) || 0;
  for (let guard = 0; guard < 1000; guard++) {
    const res = await api<{ changes: { table: string; row: Row }[]; seq: number; more: boolean }>(`/v2/sync/pull?since=${since}&limit=1000`, { timeoutMs: 30_000 });
    if (res.changes.length) applyPulled(res.changes, touched);
    since = Math.max(since, Number(res.seq) || 0);
    setState('lastSeq', String(since));
    if (res.changes.length) bump(touched);
    if (!res.more) break;
  }
}

async function cycle() {
  if (!isPaired()) { syncStatus.set({ state: 'unpaired', pending: pendingCount() }); return; }
  syncStatus.set({ state: 'syncing', error: null, pending: pendingCount() });
  const touched = new Set<string>();
  try {
    await pushOutbox();
    await runUploads().catch(() => {});
    await pullAll(touched);
    const at = new Date().toISOString();
    setState('lastSyncAt', at);
    syncStatus.set({ state: 'idle', lastSyncAt: at, error: null, pending: pendingCount() });
  } catch (e: any) {
    if (e instanceof OfflineError) syncStatus.set({ state: 'offline', error: e.message, pending: pendingCount() });
    else if (e instanceof HttpError && e.status === 401) syncStatus.set({ state: 'error', error: 'Este aparelho foi desconectado do Mac. Pareie novamente em Ajustes.', pending: pendingCount() });
    else syncStatus.set({ state: 'error', error: String(e?.message ?? e), pending: pendingCount() });
  } finally {
    for (const h of afterSyncHooks) { try { h(touched); } catch { /* ignore */ } }
  }
}

/** Runs a sync cycle now (coalesces concurrent calls). */
export function syncNow(): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await cycle(); } while (again);
    } finally { running = null; }
  })();
  return running;
}

export function scheduleSync(delayMs = 1500) {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => { debounce = null; syncNow(); }, delayMs);
}

// ── foreground loop + WebSocket ─────────────────────────────────────────────
let ws: WebSocket | null = null;
let wsRetry: ReturnType<typeof setTimeout> | null = null;
let wsBackoff = 2000;
let interval: ReturnType<typeof setInterval> | null = null;
let appStateSub: { remove(): void } | null = null;
let foreground = true;

function closeSocket() {
  if (wsRetry) { clearTimeout(wsRetry); wsRetry = null; }
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  syncStatus.set({ connected: false });
}

function openSocket() {
  if (!foreground || ws || !isPaired()) return;
  const base = currentBaseUrl();
  const token = getToken();
  if (!base || !token) return;
  const url = base.replace(/^http/, 'ws') + '/events?token=' + encodeURIComponent(token);
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => { wsBackoff = 2000; syncStatus.set({ connected: true }); };
  sock.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'data.changed') scheduleSync(400);
      else if (/^(run\.|approval\.)/.test(msg.type)) bump(['__automation']);
    } catch { /* ignore */ }
  };
  sock.onerror = () => {};
  sock.onclose = () => {
    ws = null;
    syncStatus.set({ connected: false });
    if (!foreground) return;
    wsRetry = setTimeout(() => { wsRetry = null; openSocket(); }, wsBackoff);
    wsBackoff = Math.min(wsBackoff * 2, 60_000);
  };
}

function onAppState(s: AppStateStatus) {
  const fg = s === 'active';
  if (fg === foreground) return;
  foreground = fg;
  if (fg) { syncNow().then(openSocket); startInterval(); }
  else { closeSocket(); if (interval) { clearInterval(interval); interval = null; } }
}

function startInterval() {
  if (interval) clearInterval(interval);
  interval = setInterval(() => { syncNow().then(() => { if (!ws) openSocket(); }); }, 60_000);
}

/** Starts the foreground sync loop. Returns a stop function. */
export function startSyncLoop(): () => void {
  setWriteHook(() => { syncStatus.set({ pending: pendingCount() }); scheduleSync(); });
  syncStatus.set({ lastSyncAt: getState('lastSyncAt'), pending: pendingCount() });
  foreground = AppState.currentState === 'active' || AppState.currentState == null;
  appStateSub = AppState.addEventListener('change', onAppState);
  syncNow().then(openSocket);
  startInterval();
  return () => {
    setWriteHook(null);
    appStateSub?.remove(); appStateSub = null;
    if (interval) { clearInterval(interval); interval = null; }
    closeSocket();
  };
}

export function restartSocket() { closeSocket(); openSocket(); }
