// Minimal RRULE support for what Talos creates: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, BYDAY, COUNT, UNTIL.
// Works on local calendar dates (YYYY-MM-DD) so it behaves the same on every device.
export interface RRule { freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'; interval: number; byDay: number[] | null; count: number | null; until: string | null }

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export function parseRRule(s: string | null | undefined): RRule | null {
  if (!s || s.startsWith('CRON:')) return null;
  const parts = Object.fromEntries(s.replace(/^RRULE:/, '').split(';').map((kv) => kv.split('=') as [string, string]));
  const freq = parts.FREQ as RRule['freq'];
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
  return {
    freq,
    interval: Math.max(1, Number(parts.INTERVAL) || 1),
    byDay: parts.BYDAY ? parts.BYDAY.split(',').map((d) => DAYS.indexOf(d.slice(-2))).filter((d) => d >= 0) : null,
    count: parts.COUNT ? Number(parts.COUNT) : null,
    until: parts.UNTIL ? `${parts.UNTIL.slice(0, 4)}-${parts.UNTIL.slice(4, 6)}-${parts.UNTIL.slice(6, 8)}` : null,
  };
}

const toDate = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const toYmd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);
function addMonths(d: Date, n: number, anchorDay: number) {
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(anchorDay, last)));
}

/** Next occurrence date strictly after `after` (default: the start date itself), or null when the rule ended. */
export function nextDate(rrule: string, start: string, after: string = start): string | null {
  const r = parseRRule(rrule);
  if (!r) return null;
  const s = toDate(start);
  const anchorDay = s.getUTCDate();
  let cur = s;
  for (let i = 0, n = 1; i < 5000; i++) {
    if (r.freq === 'DAILY') cur = addDays(cur, r.interval);
    else if (r.freq === 'WEEKLY') {
      if (r.byDay?.length) {
        // step day by day; when we wrap to a new week, skip (interval-1) weeks
        let d = addDays(cur, 1);
        while (!r.byDay.includes(d.getUTCDay())) d = addDays(d, 1);
        if (r.interval > 1 && d.getUTCDay() <= cur.getUTCDay()) d = addDays(d, 7 * (r.interval - 1));
        cur = d;
      } else cur = addDays(cur, 7 * r.interval);
    } else if (r.freq === 'MONTHLY') cur = addMonths(s, r.interval * n, anchorDay);
    else cur = addMonths(s, 12 * r.interval * n, anchorDay);
    n++;
    if (r.count !== null && n > r.count) return null;
    const ymd = toYmd(cur);
    if (r.until && ymd > r.until) return null;
    if (ymd > after) return ymd;
  }
  return null;
}
