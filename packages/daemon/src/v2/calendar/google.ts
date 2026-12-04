// Google Calendar via plain fetch against Calendar API v3, with OAuth 2.0 for desktop apps
// (PKCE + loopback redirect http://127.0.0.1:<port>/callback) using the user's OWN client id/secret.
// Client credentials and refresh tokens live in the macOS Keychain, never in SQLite or the repo.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { extractMeetingUrl } from './meeting.ts';
import { localDate, localMidnightIso, type CalendarProvider, type EventInput, type EventRef, type ExternalCalendar, type ExternalEvent, type FetchOpts, type FetchResult } from './types.ts';

export const GOOGLE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar'];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';
const CLIENT_KEY = 'calendar.google.client';
const tokenKey = (account: string) => `calendar.google.token:${account}`;

export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}
export type Fetch = typeof fetch;
export interface GoogleClient { clientId: string; clientSecret: string }

export class GoogleAuthError extends Error { status = 401; }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const b64url = (b: Buffer) => b.toString('base64url');

/** OAuth: client config, connect flow, refresh tokens and cached access tokens per account. */
export class GoogleAuth {
  private secrets: SecretStore;
  private fetch: Fetch;
  private access = new Map<string, { token: string; exp: number }>();
  onAuthError?: (account: string, message: string) => void;

  constructor(secrets: SecretStore, f: Fetch = fetch) { this.secrets = secrets; this.fetch = f; }

  async client(): Promise<GoogleClient | null> {
    const raw = await this.secrets.get(CLIENT_KEY);
    if (!raw) return null;
    try { const c = JSON.parse(raw); return c.clientId && c.clientSecret ? c : null; } catch { return null; }
  }
  async setClient(c: GoogleClient) {
    const clientId = String(c.clientId ?? '').trim(), clientSecret = String(c.clientSecret ?? '').trim();
    if (!clientId.endsWith('.apps.googleusercontent.com')) throw Object.assign(new Error('client id inválido (deve terminar em .apps.googleusercontent.com)'), { status: 400 });
    if (!clientSecret) throw Object.assign(new Error('client secret é obrigatório'), { status: 400 });
    await this.secrets.set(CLIENT_KEY, JSON.stringify({ clientId, clientSecret }));
  }

  /**
   * Starts the browser flow: returns the consent URL immediately; `done` resolves with the account
   * e-mail once Google redirects back to the loopback listener (or rejects after `timeoutMs`).
   */
  async connect(opts: { timeoutMs?: number; loginHint?: string } = {}): Promise<{ url: string; done: Promise<{ account: string }> }> {
    const client = await this.client();
    if (!client) throw Object.assign(new Error('Google não configurado. Rode: talos calendar google setup --client-id … --client-secret …'), { status: 400 });
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const state = b64url(randomBytes(24));
    const server = createServer();
    await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res()); });
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    const params = new URLSearchParams({
      client_id: client.clientId, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
      code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true',
      ...(opts.loginHint ? { login_hint: opts.loginHint } : {}),
    });
    const url = `${AUTH_URL}?${params}`;

    const done = new Promise<{ account: string }>((resolve, reject) => {
      const timer = setTimeout(() => { server.close(); reject(new Error('tempo esgotado esperando a autorização do Google')); }, opts.timeoutMs ?? 10 * 60_000);
      timer.unref();
      const page = (title: string, msg: string) => `<!doctype html><meta charset="utf-8"><title>Talos</title><body style="font-family:-apple-system,sans-serif;padding:48px;max-width:520px;margin:auto"><h2>${title}</h2><p>${msg}</p></body>`;
      server.on('request', async (req, res) => {
        const u = new URL(req.url ?? '/', redirectUri);
        if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
        const finish = (ok: boolean, msg: string) => {
          res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(page(ok ? 'Google Agenda conectado ✓' : 'Não foi possível conectar', msg));
          clearTimeout(timer);
          setTimeout(() => server.close(), 100).unref();
        };
        if (u.searchParams.get('state') !== state) { finish(false, 'Estado inválido. Tente de novo pelo Talos.'); reject(new Error('state inválido no retorno do Google')); return; }
        const error = u.searchParams.get('error');
        const code = u.searchParams.get('code');
        if (error || !code) { finish(false, `O Google respondeu: ${error ?? 'sem código'}.`); reject(new Error(`autorização negada (${error ?? 'sem código'})`)); return; }
        try {
          const tok = await this.tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: client.clientId, client_secret: client.clientSecret });
          if (!tok.refresh_token) throw new Error('o Google não devolveu refresh token (revogue o acesso em myaccount.google.com/permissions e tente de novo)');
          const account = emailFromIdToken(tok.id_token) ?? (await this.primaryEmail(tok.access_token));
          if (!account) throw new Error('não foi possível descobrir o e-mail da conta');
          await this.secrets.set(tokenKey(account), JSON.stringify({ refresh_token: tok.refresh_token, scope: tok.scope }));
          this.access.set(account, { token: tok.access_token, exp: Date.now() + (Number(tok.expires_in ?? 3600) - 60) * 1000 });
          finish(true, `Conta <b>${account.replace(/</g, '&lt;')}</b> conectada. Pode fechar esta aba e voltar ao Talos.`);
          resolve({ account });
        } catch (e: any) { finish(false, String(e?.message ?? e).replace(/</g, '&lt;')); reject(e); }
      });
    });
    done.catch(() => {}); // callers may ignore it; avoid unhandled rejections
    return { url, done };
  }

  private async primaryEmail(token: string): Promise<string | null> {
    const r = await this.fetch(`${API}/users/me/calendarList/primary`, { headers: { Authorization: `Bearer ${token}` } });
    return r.ok ? ((await r.json()) as any).id ?? null : null;
  }

  private async tokenRequest(body: Record<string, string>): Promise<any> {
    const r = await this.fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(`Google OAuth: ${data.error_description ?? data.error ?? `HTTP ${r.status}`}`);
      if (data.error === 'invalid_grant' || data.error === 'invalid_client' || data.error === 'unauthorized_client') throw Object.assign(new GoogleAuthError(e.message), { code: data.error });
      throw e;
    }
    return data;
  }

  async hasToken(account: string) { return !!(await this.secrets.get(tokenKey(account))); }

  /** A valid access token (refreshed with the stored refresh token when expired). */
  async accessToken(account: string, force = false): Promise<string> {
    const cur = this.access.get(account);
    if (cur && !force && cur.exp > Date.now()) return cur.token;
    const client = await this.client();
    if (!client) throw new GoogleAuthError('Google não configurado (client id/secret ausentes)');
    const raw = await this.secrets.get(tokenKey(account));
    if (!raw) throw new GoogleAuthError(`conta ${account} sem autorização; rode: talos calendar google connect`);
    const { refresh_token } = JSON.parse(raw);
    try {
      const tok = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token, client_id: client.clientId, client_secret: client.clientSecret });
      this.access.set(account, { token: tok.access_token, exp: Date.now() + (Number(tok.expires_in ?? 3600) - 60) * 1000 });
      return tok.access_token;
    } catch (e: any) {
      if (e instanceof GoogleAuthError) this.onAuthError?.(account, `autorização expirada ou revogada — reconecte (${e.message})`);
      throw e;
    }
  }

  async disconnect(account: string) {
    const raw = await this.secrets.get(tokenKey(account));
    this.access.delete(account);
    await this.secrets.delete(tokenKey(account));
    // Best effort: revoke at Google too.
    if (raw) { try { await this.fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(JSON.parse(raw).refresh_token)}`, { method: 'POST' }); } catch { /* offline */ } }
  }
}

function emailFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try { return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8')).email ?? null; } catch { return null; }
}

// ── mapping ─────────────────────────────────────────────────────────────────
const when = (t: any): { iso: string; allDay: boolean; tz: string | null } =>
  t?.date ? { iso: localMidnightIso(t.date), allDay: true, tz: t.timeZone ?? null } : { iso: new Date(t?.dateTime).toISOString(), allDay: false, tz: t?.timeZone ?? null };

export function fromGoogleEvent(e: any): ExternalEvent {
  const s = when(e.start), en = when(e.end);
  const video = (e.conferenceData?.entryPoints ?? []).find((p: any) => p.entryPointType === 'video')?.uri;
  return {
    externalId: e.id,
    title: e.summary ?? '',
    description: e.description ?? '',
    location: e.location ?? null,
    url: e.htmlLink ?? null,
    startAt: s.iso,
    endAt: en.iso,
    allDay: s.allDay,
    tz: s.tz,
    status: e.status === 'cancelled' ? 'cancelled' : e.status === 'tentative' ? 'tentative' : 'confirmed',
    attendees: (e.attendees ?? []).map((a: any) => ({ name: a.displayName ?? null, email: a.email ?? null, status: a.responseStatus, self: !!a.self, organizer: !!a.organizer })),
    meetingUrl: e.hangoutLink || video || extractMeetingUrl(e.location, e.description),
    etag: e.etag ?? null,
    updatedAt: e.updated ?? null,
    // With singleEvents=true occurrences carry recurringEventId; their id already embeds the original start.
    recurring: !!e.recurringEventId,
  };
}

export function toGoogleEvent(i: EventInput): any {
  const tz = i.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    summary: i.title,
    description: i.description || '',
    location: i.location ?? '',
    start: i.allDay ? { date: localDate(i.startAt) } : { dateTime: i.startAt, timeZone: tz },
    end: i.allDay ? { date: localDate(i.endAt) } : { dateTime: i.endAt, timeZone: tz },
  };
}

// ── provider ────────────────────────────────────────────────────────────────
export class GoogleProvider implements CalendarProvider {
  readonly source = 'google' as const;
  readonly id: string;
  readonly account: string;
  private auth: GoogleAuth;
  private fetch: Fetch;
  private wait: (ms: number) => Promise<void>;

  constructor(account: string, auth: GoogleAuth, opts: { fetch?: Fetch; sleep?: (ms: number) => Promise<void> } = {}) {
    this.account = account; this.id = `google:${account}`; this.auth = auth;
    this.fetch = opts.fetch ?? fetch; this.wait = opts.sleep ?? sleep;
  }

  /** Authenticated request with token refresh (401), backoff on rate limits/5xx, JSON result. */
  async request(method: string, path: string, body?: any): Promise<{ status: number; data: any }> {
    let refreshed = false, force = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.auth.accessToken(this.account, force);
      force = false;
      const r = await this.fetch(path.startsWith('http') ? path : API + path, {
        method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data: any = r.status === 204 ? null : await r.json().catch(() => null);
      if (r.status === 401 && !refreshed) { refreshed = force = true; continue; }
      const reason = data?.error?.errors?.[0]?.reason ?? '';
      const limited = r.status === 429 || (r.status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/.test(reason));
      if ((limited || r.status >= 500) && attempt < 4) {
        const ra = Number(r.headers.get('retry-after'));
        await this.wait(ra > 0 ? ra * 1000 : Math.min(30_000, 1000 * 2 ** attempt + Math.floor(Math.random() * 500)));
        continue;
      }
      if (!r.ok && r.status !== 404 && r.status !== 410) {
        throw Object.assign(new Error(`Google Agenda: ${data?.error?.message ?? `HTTP ${r.status}`}`), { status: r.status });
      }
      return { status: r.status, data };
    }
  }

  async listCalendars(): Promise<ExternalCalendar[]> {
    const out: ExternalCalendar[] = [];
    let page: string | undefined;
    do {
      const q = new URLSearchParams({ maxResults: '250', ...(page ? { pageToken: page } : {}) });
      const { data } = await this.request('GET', `/users/me/calendarList?${q}`);
      for (const c of data?.items ?? []) {
        if (c.deleted) continue;
        out.push({ externalId: c.id, account: this.account, name: c.summaryOverride || c.summary || c.id, color: c.backgroundColor ?? null, writable: c.accessRole === 'owner' || c.accessRole === 'writer' });
      }
      page = data?.nextPageToken;
    } while (page);
    return out;
  }

  async fetchEvents(cal: ExternalCalendar, opts: FetchOpts): Promise<FetchResult> {
    const full = !opts.syncToken;
    const events: ExternalEvent[] = [];
    const deleted: string[] = [];
    let page: string | undefined;
    let syncToken: string | null = null;
    do {
      const q = new URLSearchParams({ singleEvents: 'true', maxResults: '250' });
      if (full) { q.set('timeMin', opts.from); q.set('timeMax', opts.to); } else q.set('syncToken', opts.syncToken!);
      if (page) q.set('pageToken', page);
      const { status, data } = await this.request('GET', `/calendars/${encodeURIComponent(cal.externalId)}/events?${q}`);
      // 410 Gone: the sync token expired/invalid → start over with a full sync.
      if (status === 410) { if (full) throw new Error('Google Agenda: 410 em sincronização completa'); return this.fetchEvents(cal, { ...opts, syncToken: null }); }
      if (status === 404) throw new Error(`Google Agenda: calendário ${cal.name} não encontrado`);
      for (const e of data?.items ?? []) {
        if (e.status === 'cancelled') deleted.push(e.id); else events.push(fromGoogleEvent(e));
      }
      page = data?.nextPageToken;
      if (!page) syncToken = data?.nextSyncToken ?? null;
    } while (page);
    return { events, deleted, full, syncToken };
  }

  private eventsPath(cal: ExternalCalendar, id?: string) {
    return `/calendars/${encodeURIComponent(cal.externalId)}/events${id ? `/${encodeURIComponent(id)}` : ''}`;
  }
  async createEvent(cal: ExternalCalendar, input: EventInput) {
    const { data } = await this.request('POST', this.eventsPath(cal), toGoogleEvent(input));
    return fromGoogleEvent(data);
  }
  async updateEvent(cal: ExternalCalendar, ref: EventRef, input: EventInput) {
    const { status, data } = await this.request('PATCH', this.eventsPath(cal, ref.externalId), toGoogleEvent(input));
    if (status === 404 || status === 410) throw new Error('evento não existe mais no Google Agenda');
    return fromGoogleEvent(data);
  }
  async deleteEvent(cal: ExternalCalendar, ref: EventRef) {
    await this.request('DELETE', this.eventsPath(cal, ref.externalId)); // 404/410 = already gone
  }
}
