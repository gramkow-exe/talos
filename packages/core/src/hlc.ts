// Hybrid logical clock. Encoded as a fixed-width string so plain string comparison orders it:
//   <ms since epoch, 13 digits>-<counter, 4 hex>-<node id>
export interface Hlc { ms: number; counter: number; node: string }

export const encodeHlc = (h: Hlc) => `${String(h.ms).padStart(13, '0')}-${h.counter.toString(16).padStart(4, '0')}-${h.node}`;

export function decodeHlc(s: string): Hlc {
  const [ms, counter, ...node] = s.split('-');
  return { ms: Number(ms), counter: parseInt(counter, 16), node: node.join('-') };
}

/** HLC for a legacy timestamp (used when migrating rows that predate clocks). */
export const hlcFromIso = (iso: string | null | undefined, node = 'migrated') =>
  encodeHlc({ ms: iso ? Date.parse(iso) || 0 : 0, counter: 0, node });

export class Clock {
  private last: Hlc;
  readonly node: string;
  private now: () => number;
  constructor(node: string, now: () => number = Date.now) {
    this.node = node;
    this.now = now;
    this.last = { ms: 0, counter: 0, node };
  }
  /** A new timestamp for a local change. */
  tick(): string {
    const t = this.now();
    if (t > this.last.ms) this.last = { ms: t, counter: 0, node: this.node };
    else this.last = { ms: this.last.ms, counter: this.last.counter + 1, node: this.node };
    return encodeHlc(this.last);
  }
  /** Merge a remote timestamp so later local ticks sort after it. */
  receive(remote: string): void {
    const r = decodeHlc(remote);
    const t = this.now();
    const ms = Math.max(t, this.last.ms, r.ms);
    let counter = 0;
    if (ms === this.last.ms && ms === r.ms) counter = Math.max(this.last.counter, r.counter) + 1;
    else if (ms === this.last.ms) counter = this.last.counter + 1;
    else if (ms === r.ms) counter = r.counter + 1;
    this.last = { ms, counter, node: this.node };
  }
}
