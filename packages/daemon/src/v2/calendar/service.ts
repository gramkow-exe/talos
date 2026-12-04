// Two-way sync between Talos `calendars`/`events` and external providers (Apple, Google).
//
// Import: upstream calendars → `calendars` rows; upstream events in a window (−30 … +180 days)
// → `events` rows matched by (calendar_id, external_id); events gone upstream are tombstoned.
// Export: Talos edits (Mac or phone) in an external calendar are pushed upstream. A change is
// "pending" when events.updated_at (HLC) is newer than calendar_sync_state.synced_hlc.
// Conflicts: the side changed most recently wins (upstream `updated` vs the HLC's wall time).
// Recurring series are imported as expanded occurrences and are read-only upstream: local edits
// to an occurrence are not sent and get replaced by the upstream version on the next import.
// All writes to synced tables go through the DataRepo so phones receive them.
import { decodeHlc, uuidv7 } from '@talos/core';
import { bus } from '../../events.ts';
import { log } from '../../log.ts';
import type { DataRepo } from '../repo.ts';
import { extractMeetingUrl } from './meeting.ts';
import { CalendarState, type SyncState } from './state.ts';
import type { CalendarProvider, EventInput, ExternalCalendar, ExternalEvent } from './types.ts';

type Row = Record<string, any>;

export const LOCAL_CALENDAR_ID = 'cal_local';
const DAY = 86_400_000;
const FULL_RESYNC_MS = DAY; // incremental tokens don't slide the window; redo a full fetch daily
export const RECURRING_NOTE = 'ocorrência de evento recorrente: alterações feitas no Talos não são enviadas';

export interface CalendarReport {
  calendars: number; imported: number; updated: number; deleted: number;
  exported: { created: number; updated: number; deleted: number };
  skipped: number; errors: string[];
}

export interface CalendarServiceOpts {
  providers: () => Promise<CalendarProvider[]> | CalendarProvider[];
  now?: () => Date;
  pastDays?: number;
  futureDays?: number;
  /** Called after every sync (periodic or on demand). */
  onSynced?: (r: CalendarReport) => void;
}

const emptyReport = (): CalendarReport => ({ calendars: 0, imported: 0, updated: 0, deleted: 0, exported: { created: 0, updated: 0, deleted: 0 }, skipped: 0, errors: [] });
const hlcMs = (h: string | null | undefined) => (h ? decodeHlc(h).ms : 0);

export class CalendarService {
  readonly repo: DataRepo;
  readonly state: CalendarState;
  private opts: CalendarServiceOpts;
  private running: Promise<CalendarReport> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private unsub: (() => void) | null = null;
  lastSyncAt: string | null = null;
  lastReport: CalendarReport | null = null;
  lastError: string | null = null;
  providerErrors = new Map<string, string | null>();

  constructor(repo: DataRepo, opts: CalendarServiceOpts) {
    this.repo = repo;
    this.opts = opts;
    this.state = new CalendarState(repo.db);
  }

  private now() { return this.opts.now?.() ?? new Date(); }
  private window() {
    const n = this.now().getTime();
    return { from: new Date(n - (this.opts.pastDays ?? 30) * DAY).toISOString(), to: new Date(n + (this.opts.futureDays ?? 180) * DAY).toISOString() };
  }
  private all(sql: string, ...p: any[]) { return this.repo.db.prepare(sql).all(...p) as Row[]; }
  private one(sql: string, ...p: any[]) { return this.repo.db.prepare(sql).get(...p) as Row | undefined; }

  /** The built-in "Talos" calendar (source 'local'); default for new events when none is set. */
  ensureLocalCalendar(): Row {
    const cur = this.repo.get('calendars', LOCAL_CALENDAR_ID, true);
    if (cur && !cur.deleted_at) return cur;
    const hasDefault = this.one(`SELECT 1 FROM calendars WHERE is_default = 1 AND deleted_at IS NULL`);
    return this.repo.upsert('calendars', LOCAL_CALENDAR_ID, { source: 'local', name: 'Talos', color: '#7C5CFC', enabled: 1, is_default: hasDefault ? 0 : 1 });
  }

  start(intervalMs = 5 * 60_000) {
    this.ensureLocalCalendar();
    const run = () => { this.sync().catch((e) => log.warn('calendário: sync falhou', e?.message ?? e)); };
    setTimeout(run, 20_000).unref();
    this.timer = setInterval(run, intervalMs);
    this.timer.unref();
    // Local edits in an external calendar are exported a few seconds later, without a full import.
    this.unsub = bus.subscribe((e) => {
      if (e.type !== 'data.changed' || e.table !== 'events') return;
      if (!this.hasPending(e.ids)) return;
      if (this.debounce) clearTimeout(this.debounce);
      this.debounce = setTimeout(() => { this.debounce = null; this.sync({ exportOnly: true }).catch((err) => log.warn('calendário: exportação falhou', err?.message ?? err)); }, 3000);
      this.debounce.unref();
    });
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.unsub?.();
    this.timer = this.debounce = null; this.unsub = null;
  }

  /** Whether any of these events changed locally in an external calendar since the last sync. */
  hasPending(ids: string[]): boolean {
    for (const id of ids) {
      const e = this.one(`SELECT e.updated_at, e.deleted_at, e.calendar_id, c.source FROM events e LEFT JOIN calendars c ON c.id = e.calendar_id WHERE e.id = ?`, id);
      if (!e) continue;
      const st = this.state.get(id);
      if (st && (st.calendar_id !== e.calendar_id || e.updated_at > st.synced_hlc)) return true;
      if (!st && !e.deleted_at && (e.source === 'apple' || e.source === 'google')) return true;
    }
    return false;
  }

  /** Runs one sync (serialized: concurrent callers share the running one). */
  sync(opts: { exportOnly?: boolean } = {}): Promise<CalendarReport> {
    if (this.running) return this.running;
    this.running = this.doSync(opts).finally(() => { this.running = null; });
    return this.running;
  }
  get isRunning() { return !!this.running; }

  private async doSync(opts: { exportOnly?: boolean }): Promise<CalendarReport> {
    const report = emptyReport();
    this.ensureLocalCalendar();
    let providers: CalendarProvider[] = [];
    try { providers = await this.opts.providers(); }
    catch (e: any) { this.lastError = e?.message ?? String(e); report.errors.push(this.lastError!); return report; }
    const win = this.window();
    const live: { provider: CalendarProvider; row: Row; ext: ExternalCalendar }[] = [];

    for (const p of providers) {
      try {
        const cals = await p.listCalendars();
        const rows = this.syncCalendars(p, cals);
        const enabled = rows.filter((r) => r.row.enabled && !r.row.deleted_at);
        live.push(...enabled.map((r) => ({ provider: p, ...r })));
        if (!opts.exportOnly) {
          await p.prepare?.(enabled.map((r) => r.ext), win);
          for (const c of enabled) {
            try { await this.importCalendar(p, c.row, c.ext, win, report); this.state.setRemote(c.row.id, { last_sync_at: this.now().toISOString(), last_error: null }); }
            catch (e: any) { const m = `${c.row.name}: ${e?.message ?? e}`; report.errors.push(m); this.state.setRemote(c.row.id, { last_error: String(e?.message ?? e) }); }
          }
        }
        this.providerErrors.set(p.id, null);
      } catch (e: any) {
        const m = `${p.id}: ${e?.message ?? e}`;
        report.errors.push(m);
        this.providerErrors.set(p.id, e?.message ?? String(e));
      }
    }

    await this.exportAll(live, report);
    report.calendars = live.length;
    this.lastSyncAt = this.now().toISOString();
    this.lastReport = report;
    this.lastError = report.errors[0] ?? null;
    try { this.opts.onSynced?.(report); } catch (e) { log.warn('calendário: onSynced falhou', e); }
    if (report.imported || report.updated || report.deleted || report.exported.created || report.exported.updated || report.exported.deleted) {
      log.info(`calendário: +${report.imported} ~${report.updated} -${report.deleted} · enviados +${report.exported.created} ~${report.exported.updated} -${report.exported.deleted}`);
    }
    return report;
  }

  // ── calendars ────────────────────────────────────────────────────────────
  private ownedRows(p: CalendarProvider): Row[] {
    return p.account === undefined
      ? this.all(`SELECT * FROM calendars WHERE source = ?`, p.source)
      : this.all(`SELECT * FROM calendars WHERE source = ? AND account = ?`, p.source, p.account);
  }

  private syncCalendars(p: CalendarProvider, cals: ExternalCalendar[]): { row: Row; ext: ExternalCalendar }[] {
    const existing = this.ownedRows(p);
    const key = (account: string | null, ext: string) => `${account ?? ''}\u0000${ext}`;
    const byKey = new Map(existing.map((r) => [key(r.account, r.external_id), r]));
    const out: { row: Row; ext: ExternalCalendar }[] = [];
    const seen = new Set<string>();
    for (const c of cals) {
      const k = key(c.account, c.externalId);
      seen.add(k);
      let row = byKey.get(k);
      if (!row) {
        row = this.repo.insert('calendars', { id: uuidv7(), source: p.source, account: c.account, external_id: c.externalId, name: c.name, color: c.color ?? null, enabled: 1, is_default: 0 });
      } else if (!row.deleted_at && row.name !== c.name) {
        row = this.repo.upsert('calendars', row.id, { name: c.name });
      }
      out.push({ row, ext: c });
    }
    // Calendars removed upstream: tombstone them and their events.
    for (const r of existing) if (!r.deleted_at && !seen.has(key(r.account, r.external_id))) this.dropCalendar(r.id);
    return out;
  }

  /** Tombstones a calendar and all its events (e.g. removed upstream or account disconnected). */
  dropCalendar(calendarId: string) {
    this.repo.tx(() => {
      for (const e of this.all(`SELECT id FROM events WHERE calendar_id = ? AND deleted_at IS NULL`, calendarId)) this.repo.remove('events', e.id);
      this.repo.remove('calendars', calendarId);
    });
    this.state.deleteCalendar(calendarId);
  }

  // ── import ───────────────────────────────────────────────────────────────
  private toRow(calendarId: string, e: ExternalEvent): Row {
    return {
      calendar_id: calendarId,
      title: e.title || '(sem título)',
      description: e.description ?? '',
      location: e.location ?? null,
      meeting_url: e.meetingUrl || extractMeetingUrl(e.location, e.description, e.url) || null,
      start_at: e.startAt,
      end_at: e.endAt,
      all_day: e.allDay ? 1 : 0,
      tz: e.tz ?? null,
      rrule: null,
      status: e.status,
      attendees: JSON.stringify(e.attendees ?? []),
      external_id: e.externalId,
      etag: e.etag ?? null,
    };
  }

  private markSynced(eventId: string, row: Row, p: CalendarProvider, e: ExternalEvent | null, extra: Partial<SyncState> = {}) {
    const fresh = this.repo.get('events', eventId, true)!;
    this.state.set({
      event_id: eventId, calendar_id: fresh.calendar_id ?? row.calendar_id, provider: p.source,
      external_id: e?.externalId ?? fresh.external_id ?? null, local_id: e?.localId ?? null,
      etag: e?.etag ?? fresh.etag ?? null, upstream_updated: e?.updatedAt ?? null,
      synced_hlc: fresh.updated_at, recurring: e?.recurring ? 1 : 0, last_error: null, ...extra,
    });
  }

  private async importCalendar(p: CalendarProvider, cal: Row, ext: ExternalCalendar, win: { from: string; to: string }, report: CalendarReport) {
    const remote = this.state.remote(cal.id);
    const needFull = !remote?.full_sync_at || this.now().getTime() - Date.parse(remote.full_sync_at) > FULL_RESYNC_MS;
    const res = await p.fetchEvents(ext, { ...win, syncToken: needFull ? null : remote?.sync_token ?? null });

    const rows = this.all(`SELECT * FROM events WHERE calendar_id = ?`, cal.id);
    const byExt = new Map<string, Row>();
    for (const r of rows) if (r.external_id) { const cur = byExt.get(r.external_id); if (!cur || (cur.deleted_at && !r.deleted_at)) byExt.set(r.external_id, r); }
    const states = new Map(this.state.forCalendar(cal.id).map((s) => [s.event_id, s]));
    const byLocalId = new Map<string, Row>();
    for (const s of states.values()) if (s.local_id) { const r = rows.find((x) => x.id === s.event_id); if (r) byLocalId.set(s.local_id, r); }
    const seen = new Set<string>();
    const deleted = new Set(res.deleted ?? []);
    // Events moved locally to another calendar keep their old upstream copy until export deletes it.
    const rowIds = new Set(rows.map((r) => r.id));
    const moved = new Set([...states.values()].filter((s) => !rowIds.has(s.event_id) && s.external_id).map((s) => s.external_id!));

    for (const e of res.events) {
      if (e.status === 'cancelled' || e.endAt <= win.from || e.startAt >= win.to) { deleted.add(e.externalId); continue; }
      seen.add(e.externalId);
      if (moved.has(e.externalId)) continue;
      const row = byExt.get(e.externalId) ?? (e.localId ? byLocalId.get(e.localId) : undefined);
      const fields = this.toRow(cal.id, e);
      if (!row) {
        const id = uuidv7();
        this.repo.insert('events', { id, ...fields });
        this.markSynced(id, fields, p, e);
        report.imported++;
        continue;
      }
      if (row.external_id && row.external_id !== e.externalId) seen.add(row.external_id);
      const st = states.get(row.id);
      const pending = !!st && (row.updated_at > st.synced_hlc || st.calendar_id !== row.calendar_id);
      if (pending && st) {
        if (st.calendar_id !== row.calendar_id) { report.skipped++; continue; } // moved locally: export handles it
        const upstreamChanged = (e.etag ?? null) !== (st.etag ?? null);
        const upstreamNewer = (Date.parse(e.updatedAt ?? '') || 0) > hlcMs(row.updated_at);
        if (!st.recurring && !(upstreamChanged && upstreamNewer)) { report.skipped++; continue; } // local wins → exported below
      } else if (st && !row.deleted_at && (st.etag ?? null) === (e.etag ?? null) && row.external_id === e.externalId) {
        continue; // unchanged upstream
      }
      const diff: Row = {};
      for (const [k, v] of Object.entries(fields)) if ((row[k] ?? null) !== (v ?? null)) diff[k] = v;
      // A local tombstone is only revived when upstream wins (recurring, or edited after the deletion).
      if (Object.keys(diff).length || row.deleted_at) { this.repo.upsert('events', row.id, diff); report.updated++; }
      this.markSynced(row.id, fields, p, e);
    }

    // Deletions upstream (upstream deletion wins over unsent local edits).
    const tomb = (r: Row) => { if (!r.deleted_at) { this.repo.remove('events', r.id); report.deleted++; } this.state.delete(r.id); };
    if (res.full) {
      for (const r of rows) {
        if (!r.external_id || seen.has(r.external_id) || r.deleted_at) continue;
        if (!states.has(r.id)) continue; // never synced (e.g. created locally, not yet exported)
        if (r.end_at <= win.from || r.start_at >= win.to) continue; // outside the window: leave alone
        tomb(r);
      }
    }
    for (const id of deleted) { const r = byExt.get(id); if (r && states.has(r.id)) tomb(r); }

    const now = this.now().toISOString();
    if (res.syncToken !== undefined) this.state.setRemote(cal.id, { sync_token: res.syncToken });
    if (res.full) this.state.setRemote(cal.id, { full_sync_at: now });
  }

  // ── export ───────────────────────────────────────────────────────────────
  private input(r: Row): EventInput {
    return { title: r.title, description: r.description ?? '', location: r.location ?? null, startAt: r.start_at, endAt: r.end_at, allDay: !!r.all_day, tz: r.tz ?? null };
  }

  private async exportAll(live: { provider: CalendarProvider; row: Row; ext: ExternalCalendar }[], report: CalendarReport) {
    const byCal = new Map(live.map((l) => [l.row.id, l]));
    const fail = (id: string, e: any) => { const m = String(e?.message ?? e); this.state.setError(id, m); report.errors.push(m); };

    // 1. Events moved locally out of a synced calendar: delete the old upstream copy first.
    for (const st of this.state.all()) {
      const r = this.repo.get('events', st.event_id, true);
      if (!r || r.calendar_id === st.calendar_id) continue;
      const old = byCal.get(st.calendar_id);
      if (!old) {
        if (!this.repo.get('calendars', st.calendar_id)) { this.state.delete(st.event_id); this.repo.upsert('events', r.id, { external_id: null, etag: null }); }
        continue; // provider unavailable right now: retry later
      }
      try {
        if (st.external_id && !st.recurring) await old.provider.deleteEvent(old.ext, { externalId: st.external_id, localId: st.local_id, etag: st.etag });
        this.state.delete(st.event_id);
        this.repo.upsert('events', r.id, { external_id: null, etag: null });
        report.exported.deleted++;
      } catch (e) { fail(st.event_id, e); }
    }

    // 2. Pending creations/updates/deletions per calendar.
    for (const { provider: p, row: cal, ext } of live) {
      const rows = this.all(`SELECT e.*, s.event_id AS s_id FROM events e LEFT JOIN calendar_sync_state s ON s.event_id = e.id
        WHERE e.calendar_id = ? AND (s.event_id IS NULL OR e.updated_at > s.synced_hlc) AND NOT (e.deleted_at IS NOT NULL AND s.event_id IS NULL)`, cal.id);
      for (const r of rows) {
        const st = this.state.get(r.id);
        try {
          if (r.deleted_at) {
            if (st?.external_id && !st.recurring && ext.writable) { await p.deleteEvent(ext, { externalId: st.external_id, localId: st.local_id, etag: st.etag }); report.exported.deleted++; }
            if (st) this.state.delete(r.id); // recurring/read-only: the next import brings it back
            continue;
          }
          if (!st && r.external_id) { this.markSynced(r.id, r, p, null); continue; } // known upstream, state lost: adopt
          if (st?.recurring || (!ext.writable && st?.external_id)) {
            // Not sent upstream; clearing the etag makes the next import restore the upstream version.
            this.state.set({ ...st!, etag: null, synced_hlc: r.updated_at, last_error: st?.recurring ? RECURRING_NOTE : 'calendário somente leitura' });
            report.skipped++;
            continue;
          }
          if (!ext.writable) {
            this.state.set({ event_id: r.id, calendar_id: cal.id, provider: p.source, external_id: null, etag: null, synced_hlc: r.updated_at, last_error: 'calendário somente leitura: evento ficou só no Talos' });
            report.skipped++;
            continue;
          }
          const up = st?.external_id
            ? await p.updateEvent(ext, { externalId: st.external_id, localId: st.local_id, etag: st.etag }, this.input(r))
            : await p.createEvent(ext, this.input(r));
          const patch: Row = { external_id: up.externalId, etag: up.etag ?? null };
          if (!r.meeting_url && up.meetingUrl) patch.meeting_url = up.meetingUrl;
          for (const k of Object.keys(patch)) if ((r[k] ?? null) === (patch[k] ?? null)) delete patch[k];
          if (Object.keys(patch).length) this.repo.upsert('events', r.id, patch);
          this.markSynced(r.id, r, p, up);
          if (st?.external_id) report.exported.updated++; else report.exported.created++;
        } catch (e) {
          if (!st) this.state.set({ event_id: r.id, calendar_id: cal.id, provider: p.source, external_id: null, etag: null, synced_hlc: '', last_error: String((e as any)?.message ?? e) });
          fail(r.id, e);
        }
      }
    }
  }
}
