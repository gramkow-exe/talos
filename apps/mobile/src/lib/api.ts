// HTTP to the Mac's device listener. Tries each address from pairing (best first) and remembers the
// one that answered. The device token lives in the Keychain/Keystore (expo-secure-store), never in SQLite.
import * as SecureStore from 'expo-secure-store';
import { getState, setState } from './db';

const TOKEN_KEY = 'talos.deviceToken';
let tokenCache: string | null | undefined;

export class OfflineError extends Error { constructor(msg = 'Mac indisponível') { super(msg); } }
export class HttpError extends Error {
  status: number; body: any;
  constructor(status: number, body: any) { super(body?.error ?? `HTTP ${status}`); this.status = status; this.body = body; }
}

export function getToken(): string | null {
  if (tokenCache === undefined) tokenCache = SecureStore.getItem(TOKEN_KEY);
  return tokenCache;
}
export async function setToken(t: string | null) {
  tokenCache = t;
  if (t) await SecureStore.setItemAsync(TOKEN_KEY, t);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

export function baseUrls(): string[] {
  try { return JSON.parse(getState('baseUrls') ?? '[]'); } catch { return []; }
}
export function setBaseUrls(urls: string[]) { setState('baseUrls', JSON.stringify([...new Set(urls.map(normUrl).filter(Boolean))])); }
export const currentBaseUrl = () => getState('preferredUrl') ?? baseUrls()[0] ?? null;

export function normUrl(u: string): string {
  let s = u.trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  // Plain host without port → the device listener port.
  if (/^http:\/\/[^/:]+$/i.test(s)) s += ':7779';
  return s;
}

function ordered(): string[] {
  const urls = baseUrls();
  const pref = getState('preferredUrl');
  return pref && urls.includes(pref) ? [pref, ...urls.filter((u) => u !== pref)] : urls;
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try { return await fetch(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(timer); }
}

/** Raw request against the first reachable Mac address. Network failures → OfflineError. */
export async function apiFetch(path: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const token = getToken();
  const urls = ordered();
  if (!urls.length) throw new OfflineError('Nenhum endereço do Mac configurado');
  let lastErr: unknown = null;
  for (const base of urls) {
    try {
      const res = await fetchWithTimeout(base + path, {
        ...init,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers as Record<string, string> | undefined) },
      }, timeoutMs);
      if (getState('preferredUrl') !== base) setState('preferredUrl', base);
      return res;
    } catch (e) { lastErr = e; }
  }
  throw new OfflineError(lastErr instanceof Error && lastErr.name !== 'AbortError' ? `Mac indisponível (${lastErr.message})` : 'Mac indisponível');
}

/** JSON request; non-2xx → HttpError. */
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const res = await apiFetch(path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  }, opts.timeoutMs);
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { error: text }; }
  if (!res.ok) throw new HttpError(res.status, body);
  return body as T;
}

/** URL + headers to load a synced file (image/audio) straight from the Mac. */
export function fileSource(attachmentId: string): { uri: string; headers: Record<string, string> } | null {
  const base = currentBaseUrl();
  const token = getToken();
  if (!base || !token) return null;
  return { uri: `${base}/v2/files/${encodeURIComponent(attachmentId)}`, headers: { Authorization: `Bearer ${token}` } };
}
