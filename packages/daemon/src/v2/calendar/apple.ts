// Apple Calendar (EventKit) through the TalosCalendar.app helper (see helpers/calendar/main.swift).
// The helper prints JSON on stdout; it lives in an app bundle so the Calendar permission (TCC)
// belongs to "Talos Calendário" and not to the Node process running the daemon.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DATA_DIR, REPO_ROOT } from '../../paths.ts';
import { runProc } from '../../proc.ts';
import { extractMeetingUrl } from './meeting.ts';
import type { CalendarProvider, EventInput, EventRef, ExternalCalendar, ExternalEvent, FetchOpts, FetchResult } from './types.ts';

export type AppleAuth = 'fullAccess' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined' | 'unknown' | 'helper-missing';

/** Where the helper bundle is: $TALOS_CALENDAR_HELPER, ~/Library/Application Support/Talos/helpers, or build/. */
export function helperBundle(): string | null {
  const candidates = [process.env.TALOS_CALENDAR_HELPER, join(DATA_DIR, 'helpers/TalosCalendar.app'), join(REPO_ROOT, 'build/TalosCalendar.app')];
  for (const c of candidates) if (c && existsSync(join(c, 'Contents/MacOS/TalosCalendar'))) return c;
  return null;
}

export type HelperRunner = (args: string[]) => Promise<any>;

/** Runs the helper binary directly (it re-spawns itself "disclaimed" for TCC attribution). */
export function defaultRunner(bundle = helperBundle()): HelperRunner {
  return async (args) => {
    if (!bundle) throw new Error('helper do Calendário não compilado. Rode: bash scripts/build-calendar-helper.sh');
    const r = await runProc(join(bundle, 'Contents/MacOS/TalosCalendar'), args, { timeoutMs: 120_000 });
    let out: any;
    try { out = JSON.parse(r.stdout.trim() || 'null'); } catch { throw new Error(`helper do Calendário: resposta inválida (${(r.stderr || r.stdout).trim().slice(0, 200)})`); }
    if (r.code !== 0 || (out && typeof out === 'object' && !Array.isArray(out) && out.error)) throw new Error(out?.error ?? `helper do Calendário saiu com ${r.code}`);
    return out;
  };
}

const STATUS = new Set(['confirmed', 'tentative', 'cancelled']);

export function toExternalEvent(e: any): ExternalEvent {
  const urlMeeting = e.url ? extractMeetingUrl(e.url) : null;
  return {
    externalId: e.externalId,
    localId: e.localId ?? null,
    title: e.title ?? '',
    description: e.notes ?? '',
    location: e.location ?? null,
    url: e.url ?? null,
    startAt: e.start,
    endAt: e.end,
    allDay: !!e.allDay,
    tz: e.timeZone ?? null,
    status: STATUS.has(e.status) ? e.status : 'confirmed',
    attendees: (e.attendees ?? []).map((a: any) => ({ name: a.name ?? null, email: a.email ?? null, status: a.status, self: !!a.self })),
    meetingUrl: urlMeeting ?? extractMeetingUrl(e.location, e.notes),
    // lastModifiedDate is the etag (series edits change it for every occurrence).
    etag: e.lastModified ?? e.created ?? null,
    updatedAt: e.lastModified ?? e.created ?? null,
    recurring: !!e.recurring,
  };
}

export class AppleProvider implements CalendarProvider {
  readonly source = 'apple' as const;
  readonly id = 'apple';
  private run: HelperRunner;
  private batch: Map<string, ExternalEvent[]> | null = null;

  constructor(run: HelperRunner = defaultRunner()) { this.run = run; }

  async listCalendars(): Promise<ExternalCalendar[]> {
    const cals: any[] = await this.run(['calendars']);
    return cals.map((c) => ({ externalId: c.id, account: c.source || 'Apple', name: c.title, color: c.color ?? null, writable: !!c.writable && !c.subscribed && c.sourceType !== 'birthdays' }));
  }

  /** One helper call for all enabled calendars (each call costs ~0.5 s). */
  async prepare(cals: ExternalCalendar[], opts: { from: string; to: string }) {
    this.batch = new Map(cals.map((c) => [c.externalId, []]));
    if (!cals.length) return;
    const list: any[] = await this.run(['events', '--from', opts.from, '--to', opts.to, '--calendars', cals.map((c) => c.externalId).join(',')]);
    for (const e of list) this.batch.get(e.calendarId)?.push(toExternalEvent(e));
  }

  async fetchEvents(cal: ExternalCalendar, opts: FetchOpts): Promise<FetchResult> {
    let events = this.batch?.get(cal.externalId);
    if (!events) events = ((await this.run(['events', '--from', opts.from, '--to', opts.to, '--calendars', cal.externalId])) as any[]).map(toExternalEvent);
    return { events, full: true };
  }

  private payload(cal: ExternalCalendar, input: EventInput) {
    return { calendarId: cal.externalId, title: input.title, notes: input.description, location: input.location, start: input.startAt, end: input.endAt, allDay: input.allDay, timeZone: input.tz };
  }
  async createEvent(cal: ExternalCalendar, input: EventInput) { return toExternalEvent(await this.run(['create-event', JSON.stringify(this.payload(cal, input))])); }
  async updateEvent(cal: ExternalCalendar, ref: EventRef, input: EventInput) {
    return toExternalEvent(await this.run(['update-event', JSON.stringify({ ...this.payload(cal, input), externalId: ref.externalId, localId: ref.localId ?? undefined })]));
  }
  async deleteEvent(cal: ExternalCalendar, ref: EventRef) {
    await this.run(['delete-event', JSON.stringify({ calendarId: cal.externalId, externalId: ref.externalId, localId: ref.localId ?? undefined })]);
  }
}

// ── permission ──────────────────────────────────────────────────────────────
export async function appleStatus(run: HelperRunner = defaultRunner()): Promise<{ status: AppleAuth; helper: string | null; error?: string }> {
  const helper = helperBundle();
  if (!helper) return { status: 'helper-missing', helper: null };
  try { const r = await run(['status']); return { status: r.status, helper }; }
  catch (e: any) { return { status: 'unknown', helper, error: e?.message ?? String(e) }; }
}

/**
 * Shows the system Calendar prompt. Launched through `open` (LaunchServices) so the prompt is
 * attributed to the TalosCalendar.app bundle; the helper writes its answer to a temp file.
 */
export async function requestAppleAccess(): Promise<{ granted: boolean; status: string; error?: string }> {
  const bundle = helperBundle();
  if (!bundle) throw new Error('helper do Calendário não compilado. Rode: bash scripts/build-calendar-helper.sh');
  const dir = mkdtempSync(join(tmpdir(), 'talos-cal-'));
  const out = join(dir, 'out.json');
  try {
    const r = await runProc('/usr/bin/open', ['-n', '-W', bundle, '--args', 'request-access', '--out', out], { timeoutMs: 330_000 });
    if (!existsSync(out)) throw new Error(`não foi possível abrir o helper (${r.stderr.trim() || `código ${r.code}`})`);
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
