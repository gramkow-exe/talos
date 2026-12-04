// Provider-agnostic shapes for external calendar sync (Apple EventKit, Google Calendar).

export type CalendarSource = 'apple' | 'google';

export interface Attendee { name?: string | null; email?: string | null; status?: string; self?: boolean; organizer?: boolean }

export interface ExternalCalendar {
  externalId: string;
  /** Apple: the source title ("iCloud", "No Meu Mac", …). Google: the connected account e-mail. */
  account: string;
  name: string;
  color?: string | null;
  writable: boolean;
}

export interface ExternalEvent {
  /** Stable id inside its calendar. Expanded recurring occurrences include the occurrence start. */
  externalId: string;
  /** Provider-local id that survives server-side id changes (EventKit calendarItemIdentifier). */
  localId?: string | null;
  title: string;
  description: string;
  location?: string | null;
  url?: string | null;
  /** ISO timestamps; all-day events use local midnight and an exclusive end. */
  startAt: string;
  endAt: string;
  allDay: boolean;
  tz?: string | null;
  status: 'confirmed' | 'tentative' | 'cancelled';
  attendees: Attendee[];
  meetingUrl?: string | null;
  etag?: string | null;
  /** Last upstream modification (ISO), used for conflict resolution. */
  updatedAt?: string | null;
  /** Occurrence of a recurring series (imported expanded; never edited upstream by Talos). */
  recurring: boolean;
}

/** What Talos sends upstream when creating/updating an event. */
export interface EventInput {
  title: string;
  description: string;
  location: string | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  tz: string | null;
}

export interface EventRef { externalId: string; localId?: string | null; etag?: string | null }

export interface FetchResult {
  events: ExternalEvent[];
  /** External ids removed upstream (incremental results only). */
  deleted?: string[];
  /** true: `events` is everything in the window, so local events missing from it were deleted upstream. */
  full: boolean;
  /** New incremental sync token (undefined = provider has none). */
  syncToken?: string | null;
}

export interface FetchOpts { from: string; to: string; syncToken?: string | null }

export interface CalendarProvider {
  readonly source: CalendarSource;
  /** Unique per instance ("apple", "google:me@gmail.com"). */
  readonly id: string;
  /** Limits which `calendars` rows belong to this provider (Google: one provider per account). */
  readonly account?: string;
  listCalendars(): Promise<ExternalCalendar[]>;
  /** Optional: fetch every calendar at once before `fetchEvents` (Apple does one helper call). */
  prepare?(cals: ExternalCalendar[], opts: { from: string; to: string }): Promise<void>;
  fetchEvents(cal: ExternalCalendar, opts: FetchOpts): Promise<FetchResult>;
  createEvent(cal: ExternalCalendar, input: EventInput): Promise<ExternalEvent>;
  updateEvent(cal: ExternalCalendar, ref: EventRef, input: EventInput): Promise<ExternalEvent>;
  deleteEvent(cal: ExternalCalendar, ref: EventRef): Promise<void>;
}

/** Converts a plain local date (YYYY-MM-DD) to the ISO instant of its local midnight. */
export function localMidnightIso(date: string): string {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}

/** Local calendar date (YYYY-MM-DD) of an ISO instant. */
export function localDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
