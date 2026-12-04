import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Clock, uuidv7 } from '@talos/core';
import { openDbV2 } from '../src/v2/db.ts';
import { DataRepo } from '../src/v2/repo.ts';
import { push } from '../src/v2/sync.ts';
import { CalendarService, LOCAL_CALENDAR_ID } from '../src/v2/calendar/service.ts';
import { extractMeetingUrl } from '../src/v2/calendar/meeting.ts';
import { migrateCalendarSchema } from '../src/v2/calendar/state.ts';
import type { CalendarProvider, EventInput, EventRef, ExternalCalendar, ExternalEvent, FetchOpts, FetchResult } from '../src/v2/calendar/types.ts';

const NOW = new Date('2026-12-03T12:00:00Z');
let clock = NOW.getTime();
// HLC clocks (DataRepo, phones) read Date.now: drive them with the same fake clock as upstream.
Date.now = () => clock;
const iso = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString();

/** In-memory upstream calendar service. */
class FakeProvider implements CalendarProvider {
  readonly source = 'google' as const;
  readonly id = 'google:me@x.com';
  readonly account = 'me@x.com';
  cals: ExternalCalendar[] = [{ externalId: 'cal1', account: 'me@x.com', name: 'Trabalho', color: '#ff0000', writable: true }];
  events = new Map<string, ExternalEvent & { cal: string }>();
  calls: string[] = [];
  incremental = false;
  changedSince = new Set<string>();
  deletedSince = new Set<string>();
  private n = 0;

  add(cal: string, e: Partial<ExternalEvent> & { externalId: string }) {
    const ev = { title: 'Evento', description: '', startAt: iso(1), endAt: iso(2), allDay: false, status: 'confirmed' as const, attendees: [], recurring: false, ...e, cal, etag: `"${++this.n}"`, updatedAt: new Date(clock).toISOString() };
    this.events.set(e.externalId, ev);
    this.changedSince.add(e.externalId);
    return ev;
  }
  edit(id: string, patch: Partial<ExternalEvent>) { const cur = this.events.get(id)!; return this.add(cur.cal, { ...cur, ...patch, externalId: id }); }
  drop(id: string) { this.events.delete(id); this.deletedSince.add(id); }

  async listCalendars() { this.calls.push('list'); return this.cals; }
  async fetchEvents(cal: ExternalCalendar, opts: FetchOpts): Promise<FetchResult> {
    this.calls.push(`fetch:${cal.externalId}:${opts.syncToken ? 'inc' : 'full'}`);
    const mine = [...this.events.values()].filter((e) => e.cal === cal.externalId);
    if (this.incremental && opts.syncToken) {
      const r = { events: mine.filter((e) => this.changedSince.has(e.externalId)), deleted: [...this.deletedSince], full: false, syncToken: `tok${++this.n}` };
      this.changedSince.clear(); this.deletedSince.clear();
      return r;
    }
    this.changedSince.clear(); this.deletedSince.clear();
    return { events: mine.filter((e) => e.endAt > opts.from && e.startAt < opts.to), full: true, syncToken: this.incremental ? `tok${++this.n}` : undefined };
  }
  async createEvent(cal: ExternalCalendar, input: EventInput) {
    this.calls.push(`create:${input.title}`);
    const id = `up_${++this.n}`;
    return this.add(cal.externalId, { externalId: id, ...this.fromInput(input) });
  }
  async updateEvent(_cal: ExternalCalendar, ref: EventRef, input: EventInput) {
    this.calls.push(`update:${ref.externalId}:${input.title}`);
    if (!this.events.has(ref.externalId)) throw new Error('not found');
    return this.edit(ref.externalId, this.fromInput(input));
  }
  async deleteEvent(_cal: ExternalCalendar, ref: EventRef) { this.calls.push(`delete:${ref.externalId}`); this.drop(ref.externalId); }
  private fromInput(i: EventInput) { return { title: i.title, description: i.description, location: i.location, startAt: i.startAt, endAt: i.endAt, allDay: i.allDay, tz: i.tz }; }
}

function setup() {
  const db = openDbV2(join(mkdtempSync(join(tmpdir(), 'talos-cal-')), 'v2.db'));
  const repo = new DataRepo(db);
  const fake = new FakeProvider();
  const svc = new CalendarService(repo, { providers: () => [fake], now: () => new Date(clock) });
  const events = () => db.prepare(`SELECT * FROM events WHERE deleted_at IS NULL AND calendar_id != ? ORDER BY start_at`).all(LOCAL_CALENDAR_ID) as any[];
  const byExt = (id: string) => db.prepare('SELECT * FROM events WHERE external_id = ?').get(id) as any;
  const tick = (ms = 60_000) => { clock += ms; };
  return { db, repo, fake, svc, events, byExt, tick };
}

test('migration is idempotent and the local Talos calendar exists', () => {
  const { db, svc, repo } = setup();
  migrateCalendarSchema(db); migrateCalendarSchema(db);
  const local = svc.ensureLocalCalendar();
  assert.equal(local.source, 'local');
  assert.equal(local.name, 'Talos');
  assert.equal(local.is_default, 1);
  svc.ensureLocalCalendar();
  assert.equal((db.prepare(`SELECT count(*) AS n FROM calendars WHERE source = 'local'`).get() as any).n, 1);
  assert.ok(repo.currentSeq() > 0);
});

test('import creates calendars and events, then updates and tombstones', async () => {
  const { fake, svc, events, byExt, tick, db } = setup();
  fake.add('cal1', { externalId: 'a', title: 'Reunião', location: 'https://zoom.us/j/123456?pwd=abc' });
  fake.add('cal1', { externalId: 'b', title: 'Almoço' });
  fake.add('cal1', { externalId: 'old', title: 'Muito antigo', startAt: iso(-24 * 60), endAt: iso(-24 * 60 + 1) });
  let r = await svc.sync();
  assert.deepEqual(r.errors, []);
  assert.equal(r.imported, 2);
  const cal = db.prepare(`SELECT * FROM calendars WHERE source = 'google'`).get() as any;
  assert.equal(cal.name, 'Trabalho');
  assert.equal(cal.account, 'me@x.com');
  assert.equal(cal.external_id, 'cal1');
  assert.equal(events().length, 2);
  assert.equal(byExt('a').meeting_url, 'https://zoom.us/j/123456?pwd=abc');

  // Second run with nothing changed: no writes.
  const seq = svc.repo.currentSeq();
  r = await svc.sync();
  assert.equal(svc.repo.currentSeq(), seq);
  assert.equal(r.updated, 0);

  tick();
  fake.edit('a', { title: 'Reunião (movida)', startAt: iso(3), endAt: iso(4) });
  fake.drop('b');
  r = await svc.sync();
  assert.equal(r.updated, 1);
  assert.equal(r.deleted, 1);
  assert.equal(byExt('a').title, 'Reunião (movida)');
  assert.ok(byExt('b').deleted_at, 'deleted upstream → tombstone');
  assert.equal(fake.calls.filter((c) => c.startsWith('create') || c.startsWith('update')).length, 0, 'import never echoes back');
});

test('local edits (Mac and phone) are exported; deletions too', async () => {
  const { repo, fake, svc, byExt, tick, db } = setup();
  fake.add('cal1', { externalId: 'a', title: 'Original' });
  await svc.sync();
  const calId = (db.prepare(`SELECT id FROM calendars WHERE source = 'google'`).get() as any).id;

  // Edit on the Mac.
  tick();
  repo.upsert('events', byExt('a').id, { title: 'Editado no Mac' });
  assert.ok(svc.hasPending([byExt('a').id]));
  let r = await svc.sync();
  assert.equal(r.exported.updated, 1);
  assert.equal(fake.events.get('a')!.title, 'Editado no Mac');
  assert.ok(!svc.hasPending([byExt('a').id]));

  // New event created on a phone (pushed through sync).
  tick();
  const phone = new Clock('phone', () => clock);
  const id = uuidv7();
  push(repo, 'dev1', [{ mid: uuidv7(), table: 'events', id, op: 'upsert', hlc: phone.tick(), fields: { calendar_id: calId, title: 'Do celular', start_at: iso(5), end_at: iso(6) } }]);
  r = await svc.sync();
  assert.equal(r.exported.created, 1);
  const created = repo.get('events', id)!;
  assert.ok(created.external_id?.startsWith('up_'));
  assert.equal(fake.events.get(created.external_id)!.title, 'Do celular');
  // The next round does not re-import it as a duplicate.
  r = await svc.sync();
  assert.equal(r.imported, 0);
  assert.equal((db.prepare(`SELECT count(*) AS n FROM events WHERE title = 'Do celular'`).get() as any).n, 1);

  // Local deletion → deleted upstream.
  tick();
  repo.remove('events', id);
  r = await svc.sync();
  assert.equal(r.exported.deleted, 1);
  assert.ok(!fake.events.has(created.external_id));
  assert.ok(fake.calls.includes(`delete:${created.external_id}`));
});

test('conflicts: the most recent side wins', async () => {
  const { repo, fake, svc, byExt, tick } = setup();
  fake.add('cal1', { externalId: 'a', title: 'Base' });
  fake.add('cal1', { externalId: 'b', title: 'Base B' });
  await svc.sync();

  // a: local edit first, then upstream edit (newer) → upstream wins, nothing exported.
  tick(); repo.upsert('events', byExt('a').id, { title: 'Local A' });
  tick(); fake.edit('a', { title: 'Remoto A' });
  // b: upstream edit first, then local edit (newer) → local wins and is exported.
  tick(); fake.edit('b', { title: 'Remoto B' });
  tick(); repo.upsert('events', byExt('b').id, { title: 'Local B' });

  const r = await svc.sync();
  assert.equal(byExt('a').title, 'Remoto A');
  assert.equal(byExt('b').title, 'Local B');
  assert.equal(fake.events.get('b')!.title, 'Local B');
  assert.equal(fake.events.get('a')!.title, 'Remoto A');
  assert.equal(r.exported.updated, 1);
  assert.ok(!fake.calls.some((c) => c.startsWith('update:a')));
});

test('recurring occurrences: distinct ids, local edits are not sent and do not crash', async () => {
  const { repo, fake, svc, byExt, tick, events } = setup();
  for (const d of [0, 1, 2]) fake.add('cal1', { externalId: `series1@${iso(24 * d)}`, title: 'Daily', recurring: true, startAt: iso(24 * d), endAt: iso(24 * d + 1) });
  await svc.sync();
  assert.equal(events().filter((e) => e.title === 'Daily').length, 3);
  assert.equal(new Set(events().map((e) => e.external_id)).size, 3);
  assert.ok(events().every((e) => e.rrule === null), 'occurrences are not re-expanded locally');

  const occ = byExt(`series1@${iso(24)}`);
  tick(); repo.upsert('events', occ.id, { title: 'Só esta' });
  let r = await svc.sync();
  assert.deepEqual(r.errors, []);
  assert.ok(!fake.calls.some((c) => c.startsWith('update')), 'occurrence never edited upstream');
  // The next import restores the upstream version.
  r = await svc.sync();
  assert.equal(byExt(`series1@${iso(24)}`).title, 'Daily');

  // Deleting an occurrence locally does not delete upstream; it comes back.
  tick(); repo.remove('events', occ.id);
  await svc.sync();
  await svc.sync();
  assert.ok(!fake.calls.some((c) => c.startsWith('delete')));
  assert.equal(byExt(`series1@${iso(24)}`).deleted_at, null);
});

test('incremental sync uses the token and applies deletions', async () => {
  const { fake, svc, byExt, tick } = setup();
  fake.incremental = true;
  fake.add('cal1', { externalId: 'a', title: 'A' });
  fake.add('cal1', { externalId: 'b', title: 'B' });
  await svc.sync();
  tick(); fake.edit('a', { title: 'A2' }); fake.drop('b');
  await svc.sync();
  assert.ok(fake.calls.includes('fetch:cal1:inc'));
  assert.equal(byExt('a').title, 'A2');
  assert.ok(byExt('b').deleted_at);
  // Cancelled instances in an incremental result are deletions too.
  tick(); fake.edit('a', { status: 'cancelled' });
  await svc.sync();
  assert.ok(byExt('a').deleted_at);
});

test('calendar removed upstream is tombstoned with its events; disabled calendars are skipped', async () => {
  const { fake, svc, byExt, db, repo } = setup();
  fake.cals.push({ externalId: 'cal2', account: 'me@x.com', name: 'Feriados', writable: false });
  fake.add('cal1', { externalId: 'a' });
  fake.add('cal2', { externalId: 'h', title: 'Natal' });
  await svc.sync();
  const cal2 = db.prepare(`SELECT * FROM calendars WHERE external_id = 'cal2'`).get() as any;
  assert.ok(byExt('h'));

  // Read-only calendar: local edit is not sent, and upstream is restored.
  repo.upsert('events', byExt('h').id, { title: 'Editado' });
  await svc.sync();
  await svc.sync();
  assert.equal(byExt('h').title, 'Natal');
  assert.ok(!fake.calls.some((c) => c.startsWith('update')));

  repo.upsert('calendars', cal2.id, { enabled: 0 });
  fake.calls.length = 0;
  await svc.sync();
  assert.ok(!fake.calls.includes('fetch:cal2:full'));

  fake.cals = fake.cals.filter((c) => c.externalId !== 'cal1');
  await svc.sync();
  assert.ok((db.prepare(`SELECT deleted_at FROM calendars WHERE external_id = 'cal1'`).get() as any).deleted_at);
  assert.ok(byExt('a').deleted_at);
});

test('moving an event between calendars deletes the old upstream copy and creates a new one', async () => {
  const { fake, svc, byExt, db, repo, tick } = setup();
  fake.cals.push({ externalId: 'cal2', account: 'me@x.com', name: 'Pessoal', writable: true });
  fake.add('cal1', { externalId: 'a', title: 'Mover' });
  await svc.sync();
  const id = byExt('a').id;
  const cal2 = (db.prepare(`SELECT id FROM calendars WHERE external_id = 'cal2'`).get() as any).id;
  tick(); repo.upsert('events', id, { calendar_id: cal2 });
  await svc.sync();
  assert.ok(!fake.events.has('a'));
  const moved = repo.get('events', id)!;
  assert.equal(fake.events.get(moved.external_id)!.cal, 'cal2');
  assert.equal((db.prepare(`SELECT count(*) AS n FROM events WHERE deleted_at IS NULL AND title = 'Mover'`).get() as any).n, 1);
  // Moving to the local Talos calendar removes it upstream.
  tick(); repo.upsert('events', id, { calendar_id: LOCAL_CALENDAR_ID });
  await svc.sync();
  assert.ok(![...fake.events.values()].some((e) => e.title === 'Mover'));
  assert.equal(repo.get('events', id)!.external_id, null);
});

test('meeting URL extraction', () => {
  assert.equal(extractMeetingUrl(null, 'Entrar: https://meet.google.com/abc-defg-hij.'), 'https://meet.google.com/abc-defg-hij');
  assert.equal(extractMeetingUrl('Sala 3', 'Join https://acme.zoom.us/j/987654321?pwd=xyz or https://meet.google.com/aaa-bbbb-ccc'), 'https://acme.zoom.us/j/987654321?pwd=xyz');
  assert.equal(extractMeetingUrl('<a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting_X%40thread.v2/0?context=%7b%7d">Teams</a>'), 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_X%40thread.v2/0?context=%7b%7d');
  assert.equal(extractMeetingUrl('https://acme.webex.com/meet/fulano'), 'https://acme.webex.com/meet/fulano');
  assert.equal(extractMeetingUrl('https://example.com/zoom', 'nada aqui'), null);
  // Location is checked before the description.
  assert.equal(extractMeetingUrl('https://meet.google.com/loc-loca-loc', 'https://zoom.us/j/1'), 'https://meet.google.com/loc-loca-loc');
});
