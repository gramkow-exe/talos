// Pairing with the Mac: QR code / talos://pair link / manual code + address → device token.
import { Platform } from 'react-native';
import * as Device from 'expo-device';
import { fetchWithTimeout, normUrl, setBaseUrls, setToken } from './api';
import { setState } from './db';

export interface PairPayload { v: number; name?: string; code: string; urls: string[] }

function b64urlDecode(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(b64);
  // UTF-8 decode without TextDecoder (not guaranteed on Hermes).
  return decodeURIComponent(Array.from(bin, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
}

/** Parses `talos://pair?d=<base64url JSON>` (also accepts the raw JSON). */
export function parsePairLink(text: string): PairPayload | null {
  const s = text.trim();
  try {
    if (s.startsWith('{')) return validate(JSON.parse(s));
    const m = s.match(/[?&]d=([A-Za-z0-9_\-=%]+)/);
    if (!m) return null;
    return validate(JSON.parse(b64urlDecode(decodeURIComponent(m[1]))));
  } catch { return null; }
}
function validate(p: any): PairPayload | null {
  if (!p || typeof p.code !== 'string') return null;
  return { v: Number(p.v) || 1, name: p.name, code: p.code, urls: Array.isArray(p.urls) ? p.urls.map(String) : [] };
}

export async function pair(code: string, urls: string[], macName?: string): Promise<{ deviceId: string; server: any; url: string }> {
  const list = [...new Set(urls.map(normUrl).filter(Boolean))];
  if (!list.length) throw new Error('Informe o endereço do Mac');
  const name = Device.deviceName || (Platform.OS === 'ios' ? 'iPhone' : 'Android');
  let lastErr = 'Não foi possível falar com o Mac';
  for (const url of list) {
    try {
      const res = await fetchWithTimeout(`${url}/v2/pair`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim().toUpperCase(), name, platform: Platform.OS }),
      }, 10_000);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { lastErr = body?.error ?? `Erro ${res.status}`; if (res.status === 403) break; continue; }
      await setToken(body.token);
      setBaseUrls(list);
      setState('preferredUrl', url);
      setState('deviceId', body.deviceId);
      setState('nodeId', body.deviceId);
      setState('macName', body.server?.name ?? macName ?? 'Mac');
      setState('pairedAt', new Date().toISOString());
      setState('lastSeq', '0');
      return { deviceId: body.deviceId, server: body.server, url };
    } catch (e: any) {
      lastErr = e?.name === 'AbortError' ? `Sem resposta de ${url}` : `${url}: ${e?.message ?? e}`;
    }
  }
  throw new Error(lastErr);
}
