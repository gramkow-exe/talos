// UUIDv7: time-ordered ids, safe to generate offline on any device.
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function uuidv7(now = Date.now()): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  let ts = now;
  for (let i = 5; i >= 0; i--) { b[i] = ts & 0xff; ts = Math.floor(ts / 256); }
  b[6] = (b[6] & 0x0f) | 0x70; // version 7
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10
  const h = hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Deterministic id for join rows (e.g. a tag on an entity), so two devices never create duplicates. */
export function joinId(...parts: string[]): string {
  // FNV-1a 64-bit over the parts, twice with different seeds → 128 bits of hex.
  const h = (seed: bigint) => {
    let x = seed;
    for (const ch of parts.join('\u0000')) {
      x ^= BigInt(ch.codePointAt(0)!);
      x = (x * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return x.toString(16).padStart(16, '0');
  };
  return 'j-' + h(0xcbf29ce484222325n) + h(0x84222325cbf29ce4n);
}
