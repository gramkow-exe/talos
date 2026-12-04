import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDbV2 } from '../src/v2/db.ts';
import { DataRepo } from '../src/v2/repo.ts';
import { GoogleAuth, GoogleProvider, fromGoogleEvent, toGoogleEvent, type SecretStore } from '../src/v2/calendar/google.ts';
import { AppleProvider, toExternalEvent } from '../src/v2/calendar/apple.ts';
import { CalendarService } from '../src/v2/calendar/service.ts';

const memSecrets = (): SecretStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => { data.set(k, v); }, delete: async (k) => { data.delete(k); } };
};
const json = (status: number, body: any, headers: Record<string, string> = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const CLIENT = { clientId: 'abc.apps.googleusercontent.com', clientSecret: 'shh' };

test('Google OAuth: PKCE + loopback callback stores the refresh token in the secret store', async () => {
  const secrets = memSecrets();
  let tokenBody: URLSearchParams | null = null;
  const fakeFetch = (async (url: any, init?: any) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      tokenBody = new URLSearchParams(String(init.body));
      const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@gmail.com' })).toString('base64url')}.y`;
      return json(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, id_token: idToken });
    }
    throw new Error('unexpected ' + url);
  }) as typeof fetch;
  const auth = new GoogleAuth(secrets, fakeFetch);
  await assert.rejects(auth.connect(), /não configurado/);
  await assert.rejects(auth.setClient({ clientId: 'bad', clientSecret: 'x' }), /client id inválido/);
  await auth.setClient(CLIENT);

  const { url, done } = await auth.connect({ timeoutMs: 5000 });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  const redirect = u.searchParams.get('redirect_uri')!;
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

  // Wrong state is rejected.
  const bad = await fetch(`${redirect}?state=nope&code=c`);
  assert.equal(bad.status, 400);
  await assert.rejects(done, /state inválido/);

  // A fresh flow with the right state succeeds.
  const flow = await auth.connect({ timeoutMs: 5000 });
  const u2 = new URL(flow.url);
  const res = await fetch(`${u2.searchParams.get('redirect_uri')}?state=${u2.searchParams.get('state')}&code=THECODE`);
  assert.equal(res.status, 200);
  assert.deepEqual(await flow.done, { account: 'me@gmail.com' });
  assert.equal(tokenBody!.get('code'), 'THECODE');
  assert.equal(tokenBody!.get('grant_type'), 'authorization_code');
  assert.ok(tokenBody!.get('code_verifier')!.length >= 43);
  assert.equal(JSON.parse(secrets.data.get('calendar.google.token:me@gmail.com')!).refresh_token, 'RT');
  assert.equal(await auth.accessToken('me@gmail.com'), 'AT');
});

function googleFixture() {
  const secrets = memSecrets();
  secrets.data.set('calendar.google.client', JSON.stringify(CLIENT));
  secrets.data.set('calendar.google.token:me@gmail.com', JSON.stringify({ refresh_token: 'RT' }));
  const calls: { method: string; url: string; body?: any; auth?: string }[] = [];
  let refreshes = 0;
  const routes: ((m: string, u: URL, body: any) => Response | null)[] = [];
  const f = (async (url: any, init: any = {}) => {
    const u = new URL(String(url));
    if (u.href.startsWith('https://oauth2.googleapis.com/token')) { refreshes++; return json(200, { access_token: `AT${refreshes}`, expires_in: 3600 }); }
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method ?? 'GET', url: u.pathname + u.search, body, auth: init.headers?.Authorization });
    for (const r of routes) { const res = r(init.method ?? 'GET', u, body); if (res) return res; }
    return json(404, { error: { message: 'not found' } });
  }) as typeof fetch;
  const auth = new GoogleAuth(secrets, f);
  const provider = new GoogleProvider('me@gmail.com', auth, { fetch: f, sleep: async () => {} });
  return { provider, calls, routes, refreshes: () => refreshes };
}

const gEvent = (id: string, extra: any = {}) => ({
  id, etag: `"e-${id}"`, status: 'confirmed', summary: `Evento ${id}`, updated: '2026-12-01T10:00:00.000Z',
  start: { dateTime: '2026-12-05T13:00:00-03:00', timeZone: 'America/Sao_Paulo' }, end: { dateTime: '2026-12-05T14:00:00-03:00' }, ...extra,
});

test('Google: calendar list, full sync with paging, incremental, 410 → full resync', async () => {
  const { provider, calls, routes } = googleFixture();
  let syncTokenValid = true;
  routes.push((m, u) => {
    if (u.pathname === '/calendar/v3/users/me/calendarList') {
      return json(200, { items: [
        { id: 'me@gmail.com', summary: 'Igor', backgroundColor: '#9fe1e7', accessRole: 'owner' },
        { id: 'pt.brazilian#holiday@group.v.calendar.google.com', summary: 'Feriados', accessRole: 'reader' },
      ] });
    }
    if (u.pathname === '/calendar/v3/calendars/me%40gmail.com/events' && m === 'GET') {
      if (u.searchParams.get('syncToken')) {
        if (!syncTokenValid) return json(410, { error: { message: 'gone' } });
        return json(200, { items: [gEvent('a', { summary: 'A2' }), { id: 'b', status: 'cancelled' }], nextSyncToken: 'T2' });
      }
      assert.equal(u.searchParams.get('singleEvents'), 'true');
      assert.ok(u.searchParams.get('timeMin') && u.searchParams.get('timeMax'));
      if (!u.searchParams.get('pageToken')) return json(200, { items: [gEvent('a')], nextPageToken: 'P2' });
      return json(200, { items: [gEvent('b'), gEvent('r_20261206T160000Z', { recurringEventId: 'r', originalStartTime: { dateTime: '2026-12-06T13:00:00-03:00' } })], nextSyncToken: 'T1' });
    }
    return null;
  });
  const cals = await provider.listCalendars();
  assert.deepEqual(cals.map((c) => [c.name, c.writable]), [['Igor', true], ['Feriados', false]]);
  const full = await provider.fetchEvents(cals[0], { from: '2026-11-03T00:00:00Z', to: '2027-06-01T00:00:00Z' });
  assert.equal(full.full, true);
  assert.equal(full.syncToken, 'T1');
  assert.deepEqual(full.events.map((e) => e.externalId), ['a', 'b', 'r_20261206T160000Z']);
  assert.equal(full.events[2].recurring, true);
  assert.equal(full.events[0].startAt, '2026-12-05T16:00:00.000Z');

  const inc = await provider.fetchEvents(cals[0], { from: '', to: '', syncToken: 'T1' });
  assert.equal(inc.full, false);
  assert.deepEqual(inc.deleted, ['b']);
  assert.equal(inc.events[0].title, 'A2');
  assert.equal(inc.syncToken, 'T2');

  syncTokenValid = false;
  const again = await provider.fetchEvents(cals[0], { from: '2026-11-03T00:00:00Z', to: '2027-06-01T00:00:00Z', syncToken: 'T2' });
  assert.equal(again.full, true, '410 falls back to a full sync');
  assert.equal(again.events.length, 3);
  assert.ok(calls.some((c) => c.url.includes('syncToken=T2')));
});

test('Google: token refresh on 401, backoff on 429, create/update/delete payloads', async () => {
  const { provider, calls, routes, refreshes } = googleFixture();
  let first401 = true, rateLimited = 2;
  routes.push((m, u, body) => {
    if (u.pathname.endsWith('/events') && m === 'POST') {
      if (first401) { first401 = false; return json(401, { error: { message: 'expired' } }); }
      if (rateLimited-- > 0) return json(429, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }, { 'retry-after': '0' });
      return json(200, gEvent('new1', { summary: body.summary, hangoutLink: 'https://meet.google.com/abc-defg-hij' }));
    }
    if (u.pathname.endsWith('/events/new1') && m === 'PATCH') return json(200, gEvent('new1', { summary: body.summary, etag: '"v2"' }));
    if (u.pathname.endsWith('/events/new1') && m === 'DELETE') return new Response(null, { status: 204 });
    return null;
  });
  const cal = { externalId: 'me@gmail.com', account: 'me@gmail.com', name: 'Igor', writable: true };
  const created = await provider.createEvent(cal, { title: 'Novo', description: 'd', location: null, startAt: '2026-12-05T16:00:00.000Z', endAt: '2026-12-05T17:00:00.000Z', allDay: false, tz: 'America/Sao_Paulo' });
  assert.equal(created.externalId, 'new1');
  assert.equal(created.meetingUrl, 'https://meet.google.com/abc-defg-hij');
  assert.equal(refreshes(), 2, 'initial token + forced refresh after 401');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 4); // 401, 429, 429, ok
  const updated = await provider.updateEvent(cal, { externalId: 'new1' }, { title: 'Editado', description: '', location: null, startAt: '2026-12-05T16:00:00.000Z', endAt: '2026-12-05T17:00:00.000Z', allDay: false, tz: null });
  assert.equal(updated.etag, '"v2"');
  assert.equal(calls.find((c) => c.method === 'PATCH')!.body.summary, 'Editado');
  await provider.deleteEvent(cal, { externalId: 'new1' });
  assert.ok(calls.some((c) => c.method === 'DELETE'));
});

test('Google mapping: all-day dates, conference links, meeting URL fallback', () => {
  const allDay = fromGoogleEvent({ id: 'x', etag: '"1"', summary: 'Férias', start: { date: '2026-12-24' }, end: { date: '2026-12-26' } });
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.startAt, new Date(2026, 11, 24).toISOString());
  assert.equal(allDay.endAt, new Date(2026, 11, 26).toISOString());
  assert.deepEqual(toGoogleEvent({ title: 'Férias', description: '', location: null, startAt: allDay.startAt, endAt: allDay.endAt, allDay: true, tz: null }).start, { date: '2026-12-24' });
  const conf = fromGoogleEvent(gEvent('c', { conferenceData: { entryPoints: [{ entryPointType: 'phone', uri: 'tel:+1' }, { entryPointType: 'video', uri: 'https://zoom.us/j/42' }] } }));
  assert.equal(conf.meetingUrl, 'https://zoom.us/j/42');
  const desc = fromGoogleEvent(gEvent('d', { description: 'Link: <a href="https://teams.microsoft.com/l/meetup-join/abc">entrar</a>' }));
  assert.equal(desc.meetingUrl, 'https://teams.microsoft.com/l/meetup-join/abc');
});

test('Apple provider maps helper output and batches one events call per sync', async () => {
  const calls: string[][] = [];
  const store: any[] = [
    { externalId: 'E1', localId: 'L1', calendarId: 'C1', title: 'Dentista', notes: 'https://meet.google.com/aaa-bbbb-ccc', location: null, url: null, start: '2026-12-05T13:00:00.000Z', end: '2026-12-05T14:00:00.000Z', allDay: false, timeZone: 'America/Sao_Paulo', recurring: false, lastModified: '2026-12-01T00:00:00.000Z', status: 'confirmed', attendees: [] },
    { externalId: 'S1@2026-12-06T13:00:00.000Z', localId: 'L2', calendarId: 'C1', title: 'Daily', notes: '', start: '2026-12-06T13:00:00.000Z', end: '2026-12-06T13:15:00.000Z', allDay: false, recurring: true, lastModified: '2026-11-01T00:00:00.000Z', status: 'confirmed', attendees: [{ name: 'Ana', email: 'ana@x.com', status: 'accepted' }] },
  ];
  const runner = async (args: string[]) => {
    calls.push(args);
    if (args[0] === 'calendars') return [
      { id: 'C1', title: 'Casa', color: '#FF0000', source: 'iCloud', sourceType: 'icloud', writable: true, subscribed: false },
      { id: 'C2', title: 'Aniversários', color: '#00FF00', source: 'Outros', sourceType: 'birthdays', writable: false, subscribed: false },
    ];
    if (args[0] === 'events') return store;
    if (args[0] === 'create-event') { const p = JSON.parse(args[1]); return { ...store[0], externalId: 'E9', localId: 'L9', title: p.title, notes: p.notes }; }
    if (args[0] === 'update-event' || args[0] === 'delete-event') return { ok: true, ...store[0], title: JSON.parse(args[1]).title ?? '' };
    throw new Error('unexpected');
  };
  const apple = new AppleProvider(runner);
  const db = openDbV2(join(mkdtempSync(join(tmpdir(), 'talos-cal-apple-')), 'v2.db'));
  const repo = new DataRepo(db);
  const svc = new CalendarService(repo, { providers: () => [apple] });
  const r = await svc.sync();
  assert.deepEqual(r.errors, []);
  assert.equal(calls.filter((c) => c[0] === 'events').length, 1, 'single helper call for all calendars');
  const evs = db.prepare(`SELECT * FROM events WHERE deleted_at IS NULL ORDER BY start_at`).all() as any[];
  assert.equal(evs.length, 2);
  assert.equal(evs[0].meeting_url, 'https://meet.google.com/aaa-bbbb-ccc');
  assert.equal(JSON.parse(evs[1].attendees)[0].email, 'ana@x.com');
  const cals = db.prepare(`SELECT * FROM calendars WHERE source = 'apple' ORDER BY name`).all() as any[];
  assert.deepEqual(cals.map((c) => [c.name, c.account]), [['Aniversários', 'Outros'], ['Casa', 'iCloud']]);
  assert.equal(toExternalEvent(store[1]).recurring, true);

  // Local new event in the Apple calendar → create-event with the right payload.
  const calId = cals[1].id;
  repo.insert('events', { id: 'ev-local', calendar_id: calId, title: 'Criado no Talos', description: 'nota', start_at: '2026-12-10T12:00:00.000Z', end_at: '2026-12-10T13:00:00.000Z' });
  const r2 = await svc.sync();
  assert.equal(r2.exported.created, 1);
  const create = calls.find((c) => c[0] === 'create-event')!;
  assert.deepEqual(JSON.parse(create[1]), { calendarId: 'C1', title: 'Criado no Talos', notes: 'nota', location: null, start: '2026-12-10T12:00:00.000Z', end: '2026-12-10T13:00:00.000Z', allDay: false, timeZone: null });
  assert.equal(repo.get('events', 'ev-local')!.external_id, 'E9');
});
