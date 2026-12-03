import { networkInterfaces, hostname } from 'node:os';
import { execFileSync } from 'node:child_process';

export const HOOKS_PORT = Number(process.env.TALOS_HOOKS_PORT || 7778);

/** Bonjour name (e.g. "Igors-MacBook-Pro.local") used by other devices on the LAN. */
export function lanHostname(): string {
  try {
    const n = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 }).trim();
    if (n) return `${n}.local`;
  } catch { /* fallback */ }
  const h = hostname();
  return h.endsWith('.local') ? h : `${h}.local`;
}

/** First private IPv4 address of this Mac (Wi-Fi / Ethernet). */
export function lanIp(): string | null {
  const ifs = networkInterfaces();
  const order = ['en0', 'en1', ...Object.keys(ifs)];
  for (const name of order) {
    for (const a of ifs[name] ?? []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
    }
  }
  return null;
}

/** Tiny fixed-window rate limiter per client IP. */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private limit: number;
  private windowMs: number;
  constructor(limit: number, windowMs: number) { this.limit = limit; this.windowMs = windowMs; }
  allow(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || now > h.reset) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); return true; }
    h.n++;
    if (this.hits.size > 5000) this.hits.clear();
    return h.n <= this.limit;
  }
}
