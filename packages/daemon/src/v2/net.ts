// How phones reach the Mac: Tailscale (recommended: private, encrypted, works anywhere) and,
// optionally, the local network (advertised with Bonjour as _talos._tcp).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { hostname } from 'node:os';
import { lanHostname, lanIp } from '../network.ts';
import { log } from '../log.ts';

const run = promisify(execFile);
export const REMOTE_PORT = Number(process.env.TALOS_REMOTE_PORT || 7779);

const TAILSCALE_BINS = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'];
export const tailscaleBin = () => TAILSCALE_BINS.find((p) => existsSync(p)) ?? null;

export interface TailscaleInfo { installed: boolean; running: boolean; dnsName: string | null; ips: string[]; serve: string | null }

export async function tailscaleInfo(): Promise<TailscaleInfo> {
  const bin = tailscaleBin();
  if (!bin) return { installed: false, running: false, dnsName: null, ips: [], serve: null };
  try {
    const { stdout } = await run(bin, ['status', '--json'], { timeout: 4000 });
    const s = JSON.parse(stdout);
    const dnsName = s.Self?.DNSName ? String(s.Self.DNSName).replace(/\.$/, '') : null;
    let serve: string | null = null;
    try {
      const { stdout: sv } = await run(bin, ['serve', 'status', '--json'], { timeout: 4000 });
      if (sv.includes(String(REMOTE_PORT)) && dnsName) serve = `https://${dnsName}`;
    } catch { /* serve not configured */ }
    return { installed: true, running: s.BackendState === 'Running', dnsName, ips: s.Self?.TailscaleIPs ?? [], serve };
  } catch {
    return { installed: true, running: false, dnsName: null, ips: [], serve: null };
  }
}

/** Publishes the device API over HTTPS on the tailnet (https://<mac>.<tailnet>.ts.net). */
export async function tailscaleServe(): Promise<string> {
  const bin = tailscaleBin();
  if (!bin) throw new Error('Tailscale não está instalado (https://tailscale.com/download/mac)');
  await run(bin, ['serve', '--bg', '--https=443', `http://127.0.0.1:${REMOTE_PORT}`], { timeout: 20_000 });
  const info = await tailscaleInfo();
  return info.serve ?? (info.dnsName ? `https://${info.dnsName}` : '');
}

const v4 = (a: string) => a.replace(/^::ffff:/, '');
function inCidr4(ip: string, base: string, bits: number) {
  const n = (x: string) => x.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (n(ip) & mask) === (n(base) & mask);
}

/** Source-IP allowlist for the device listener: loopback (tailscale serve), Tailscale, and LAN when enabled. */
export function remoteAllowed(addr: string | undefined, lan: boolean): boolean {
  if (!addr) return false;
  const a = v4(addr);
  if (a === '127.0.0.1' || a === '::1') return true;
  if (inCidr4(a, '100.64.0.0', 10) || a.toLowerCase().startsWith('fd7a:115c:a1e0:')) return true; // Tailscale
  if (!lan) return false;
  return inCidr4(a, '10.0.0.0', 8) || inCidr4(a, '172.16.0.0', 12) || inCidr4(a, '192.168.0.0', 16) || /^fe80:/i.test(a) || /^f[cd]/i.test(a);
}

/** Bonjour advertisement (macOS dns-sd), so phones on the same Wi-Fi find the Mac without typing an address. */
export class Bonjour {
  private child: ChildProcess | null = null;
  start() {
    if (this.child || process.platform !== 'darwin') return;
    const name = `Talos (${hostname().replace(/\.local$/, '')})`;
    this.child = spawn('/usr/bin/dns-sd', ['-R', name, '_talos._tcp', 'local', String(REMOTE_PORT), 'v=2'], { stdio: 'ignore' });
    this.child.on('exit', () => { this.child = null; });
    log.info(`Bonjour: anunciando "${name}" (_talos._tcp:${REMOTE_PORT})`);
  }
  stop() { this.child?.kill(); this.child = null; }
}

/** Addresses a phone can try, best first (used in the pairing QR code). */
export async function remoteUrls(lan: boolean): Promise<string[]> {
  const ts = await tailscaleInfo();
  const urls: string[] = [];
  if (ts.serve) urls.push(ts.serve);
  if (ts.running && ts.dnsName) urls.push(`http://${ts.dnsName}:${REMOTE_PORT}`);
  for (const ip of ts.ips.filter((i) => i.includes('.'))) urls.push(`http://${ip}:${REMOTE_PORT}`);
  if (lan) {
    urls.push(`http://${lanHostname()}:${REMOTE_PORT}`);
    const ip = lanIp(); if (ip) urls.push(`http://${ip}:${REMOTE_PORT}`);
  }
  return [...new Set(urls)];
}
