// HTTP + WebSocket client for the local daemon (talosd).
import { native, isTauri } from './native.ts';

interface Config { url: string; token: string | null }
let config: Config | null = null;

async function loadConfig(): Promise<Config> {
  if (config) return config;
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core');
    const c = await invoke<{ url: string; token: string | null }>('daemon_config');
    config = { url: c.url, token: c.token };
  } else {
    // Browser dev: `?url=http://127.0.0.1:7790&token=...` once, then remembered.
    const q = new URLSearchParams(location.search);
    if (q.get('token')) { localStorage.setItem('talos.token', q.get('token')!); localStorage.setItem('talos.url', q.get('url') ?? 'http://127.0.0.1:7777'); }
    config = { url: localStorage.getItem('talos.url') ?? 'http://127.0.0.1:7777', token: localStorage.getItem('talos.token') };
  }
  return config;
}

export class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const c = await loadConfig();
  if (!c.token) throw new ApiError(401, 'Token do daemon não encontrado. Rode `npm run setup`.');
  let res: Response;
  try {
    res = await fetch(c.url + path, {
      method,
      headers: { Authorization: `Bearer ${c.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'O daemon do Talos não está rodando (talos status).');
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText);
  return data as T;
}
export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b ?? {});
export const put = <T = any>(p: string, b?: unknown) => api<T>('PUT', p, b ?? {});
export const patch = <T = any>(p: string, b?: unknown) => api<T>('PATCH', p, b ?? {});
export const del = <T = any>(p: string) => api<T>('DELETE', p);

/** Raw bytes upload (attachments / audio): resumable chunks like the phone uses. */
export async function uploadFile(id: string, blob: Blob, onProgress?: (p: number) => void): Promise<void> {
  const c = await loadConfig();
  const CHUNK = 1024 * 1024;
  let offset = 0;
  while (offset < blob.size) {
    const part = blob.slice(offset, offset + CHUNK);
    const res = await fetch(`${c.url}/v2/files/${id}?offset=${offset}`, { method: 'PUT', headers: { Authorization: `Bearer ${c.token}` }, body: part });
    const data = await res.json();
    if (res.status === 409 && typeof data.expected === 'number') { offset = data.expected; continue; }
    if (!res.ok) throw new ApiError(res.status, data?.error ?? 'Falha no envio');
    offset = data.received;
    onProgress?.(offset / blob.size);
  }
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  await post(`/v2/files/${id}/complete`, { sha256 });
}

export async function fileUrl(id: string): Promise<string> {
  const c = await loadConfig();
  const res = await fetch(`${c.url}/v2/files/${id}`, { headers: { Authorization: `Bearer ${c.token}` } });
  return URL.createObjectURL(await res.blob());
}

// ── live events ─────────────────────────────────────────────────────────
type Listener = (e: any) => void;
const listeners = new Set<Listener>();
let ws: WebSocket | null = null;
let retry = 0;
export const connection = { online: false, subs: new Set<() => void>() };
const setOnline = (v: boolean) => { if (connection.online !== v) { connection.online = v; connection.subs.forEach((f) => f()); } };

export async function connectEvents() {
  const c = await loadConfig();
  if (!c.token) return;
  ws = new WebSocket(`${c.url.replace(/^http/, 'ws')}/events?token=${encodeURIComponent(c.token)}`);
  ws.onopen = () => { retry = 0; setOnline(true); listeners.forEach((l) => l({ type: 'connected' })); };
  ws.onmessage = (m) => { try { const e = JSON.parse(m.data); listeners.forEach((l) => l(e)); } catch { /* ignore */ } };
  ws.onclose = () => { setOnline(false); setTimeout(connectEvents, Math.min(15000, 500 * 2 ** retry++)); };
}
export function onEvent(l: Listener) { listeners.add(l); return () => { listeners.delete(l); }; }

// Desktop notifications for reminders/flows while the app runs (the daemon also uses ntfy).
onEvent((e) => { if (e.type === 'notify' && document.visibilityState !== 'visible') native.notify(e.title, e.message); });
