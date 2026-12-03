// Pairing phones with the Mac. The Mac shows a short-lived one-time code (inside a QR code with the
// addresses to reach it); the phone redeems it for a long-lived device token. Only the token's hash is stored.
import type { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { uuidv7 } from '@talos/core';
import { bus } from '../events.ts';

const PAIR_TTL_MS = 10 * 60_000;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export interface Device { id: string; name: string; platform: string | null; created_at: string; last_seen_at: string | null; last_seq: number; revoked_at: string | null }

export class Devices {
  private db: DatabaseSync;
  private codes = new Map<string, number>(); // code → expiry
  private failures = 0;

  constructor(db: DatabaseSync) { this.db = db; }

  /** New one-time pairing code (8 chars, no ambiguous letters). */
  createPairingCode(): { code: string; expiresAt: string } {
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 8; i++) code += alphabet[randomInt(alphabet.length)];
    const exp = Date.now() + PAIR_TTL_MS;
    for (const [c, e] of this.codes) if (e < Date.now()) this.codes.delete(c);
    this.codes.set(code, exp);
    return { code, expiresAt: new Date(exp).toISOString() };
  }

  redeem(code: string, name: string, platform?: string): { deviceId: string; token: string } {
    const c = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const exp = this.codes.get(c);
    if (!exp || exp < Date.now()) {
      // Brute force protection: after many wrong codes, all outstanding codes are invalidated.
      if (++this.failures >= 20) { this.codes.clear(); this.failures = 0; }
      throw Object.assign(new Error('Código inválido ou expirado'), { status: 403 });
    }
    this.codes.delete(c);
    this.failures = 0;
    const id = uuidv7();
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO devices (id, name, platform, token_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, String(name || 'Dispositivo').slice(0, 80), platform ?? null, hash(token), new Date().toISOString());
    bus.publish({ type: 'devices.changed' });
    return { deviceId: id, token: `${id}.${token}` };
  }

  /** Validates `<deviceId>.<secret>`; returns the device or null. */
  authenticate(bearer: string | null | undefined): Device | null {
    if (!bearer) return null;
    const dot = bearer.indexOf('.');
    if (dot < 0) return null;
    const id = bearer.slice(0, dot);
    const row = this.db.prepare('SELECT * FROM devices WHERE id = ? AND revoked_at IS NULL').get(id) as any;
    if (!row) return null;
    const a = Buffer.from(hash(bearer.slice(dot + 1)), 'hex'), b = Buffer.from(row.token_hash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return row as Device;
  }

  touch(id: string, lastSeq?: number) {
    if (lastSeq === undefined) this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    else this.db.prepare('UPDATE devices SET last_seen_at = ?, last_seq = MAX(last_seq, ?) WHERE id = ?').run(new Date().toISOString(), lastSeq, id);
  }

  list(): Device[] { return this.db.prepare('SELECT id, name, platform, created_at, last_seen_at, last_seq, revoked_at FROM devices ORDER BY created_at').all() as any; }
  revoke(id: string) { this.db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), id); bus.publish({ type: 'devices.changed' }); }
  rename(id: string, name: string) { this.db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(String(name).slice(0, 80), id); bus.publish({ type: 'devices.changed' }); }
}
