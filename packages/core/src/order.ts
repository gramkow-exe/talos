// Fractional ordering keys: a key strictly between two others can always be generated,
// so reordering a block/task touches only that row (no renumbering, no sync conflicts).
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const MID = DIGITS[Math.floor(BASE / 2)];

const val = (c: string | undefined, dflt: number) => (c === undefined ? dflt : DIGITS.indexOf(c));

/** Key strictly between a and b (either may be null for start/end). Keys never end in '0'. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`);
  const lo = a ?? '', hi = b;
  let out = '';
  for (let i = 0; ; i++) {
    const l = val(lo[i], 0);
    const h = hi === null ? BASE : val(hi[i], BASE);
    if (l === h) { out += DIGITS[l]; continue; }
    if (h - l > 1) return out + DIGITS[Math.floor((l + h) / 2)];
    // Adjacent digits: take the low one and find a key above the rest of `lo`.
    out += DIGITS[l];
    const rest = lo.slice(i + 1);
    for (let j = 0; ; j++) {
      const d = val(rest[j], 0);
      if (d < BASE - 1) {
        const up = Math.floor((d + BASE) / 2);
        // `out` already holds rest[0..j) (appended below), so only the new digit goes on.
        return out + DIGITS[up === d ? d + 1 : up];
      }
      out += rest[j];
    }
  }
}

/** n keys in ascending order between a and b, evenly spread. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [keyBetween(a, b)];
  const m = keyBetween(a, b);
  const left = Math.floor((n - 1) / 2);
  return [...keysBetween(a, m, left), m, ...keysBetween(m, b, n - 1 - left)];
}

export const FIRST_KEY = MID;
