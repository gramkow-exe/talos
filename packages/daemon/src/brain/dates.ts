// Date helpers for the second brain. All "wall clock" strings are in the Mac's local timezone.

const pad = (n: number) => String(n).padStart(2, '0');

/** Local `YYYY-MM-DD`. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local `YYYY-MM-DD HH:mm` — the format written into notes as `(@…)`. */
export function localStamp(d: Date): string {
  return `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Parses `YYYY-MM-DD` or `YYYY-MM-DD HH:mm` (local). Date-only values use `defaultTime`. */
export function parseLocalStamp(s: string, defaultTime = '09:00'): Date | null {
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (!m) return null;
  const [dh, dm] = defaultTime.split(':').map(Number);
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : dh, m[5] ? +m[5] : dm, 0, 0);
  return isNaN(d.getTime()) ? null : d;
}

const WEEKDAYS: Record<string, number> = {
  dom: 0, domingo: 0, seg: 1, segunda: 1, ter: 2, terca: 2, qua: 3, quarta: 3,
  qui: 4, quinta: 4, sex: 5, sexta: 5, sab: 6, sabado: 6,
};

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * Natural-language date/time in Portuguese (and ISO). Examples:
 * "amanhã 9h", "hoje 14:30", "seg 10:00", "sexta", "25/12 8h", "daqui 10 min", "em 2 horas",
 * "depois de amanhã", "2026-12-02 09:00". Returns null if nothing recognisable.
 */
export function parseWhen(input: string, ref = new Date(), defaultTime = '09:00'): Date | null {
  const raw = input.trim();
  const iso = parseLocalStamp(raw, defaultTime);
  if (iso) return iso;
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) { const d = new Date(raw); return isNaN(d.getTime()) ? null : d; }

  let s = strip(raw);
  // Relative: "daqui 10 min", "em 2 horas", "10min", "+30m"
  const rel = s.match(/^(daqui(?: a)?|em|\+)?\s*(\d+)\s*(m|min|mins|minuto|minutos|h|hr|hora|horas|d|dia|dias|sem|semana|semanas)$/);
  // Bare "9h" is a clock time; relative hours need "daqui"/"em"/"+".
  if (rel && (rel[1] || !/^h/.test(rel[3]))) {
    rel.splice(1, 1);
    const n = +rel[1]; const u = rel[2];
    const ms = u.startsWith('m') ? 60_000 : u.startsWith('h') ? 3_600_000 : u.startsWith('s') ? 7 * 86_400_000 : 86_400_000;
    return new Date(ref.getTime() + n * ms);
  }

  // Extract a time part: "9h", "9h30", "14:30", "às 9"
  let hh: number | null = null, mm = 0;
  const t = s.match(/(?:^|\s)(?:as\s+|a\s+)?(\d{1,2})(?::(\d{2})|h(\d{2})?)(?:\s|$)/) ?? s.match(/(?:^|\s)as\s+(\d{1,2})(?:\s|$)/);
  if (t) {
    hh = +t[1]; mm = +(t[2] ?? t[3] ?? 0);
    if (hh > 23 || mm > 59) return null;
    s = (s.slice(0, t.index) + ' ' + s.slice(t.index! + t[0].length)).replace(/\s+/g, ' ').trim();
  }

  let day: Date | null = null;
  const base = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  if (!s || s === 'hoje') day = base;
  else if (s === 'amanha') day = addDays(base, 1);
  else if (s === 'depois de amanha') day = addDays(base, 2);
  else if (/^(?:proxima |proximo )?semana que vem$|^proxima semana$/.test(s)) day = addDays(base, 7);
  else {
    const wd = s.replace(/^(?:na |no |proxima |proximo )/, '').replace(/-feira$/, '').replace(/ feira$/, '');
    if (wd in WEEKDAYS) {
      let diff = (WEEKDAYS[wd] - base.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      day = addDays(base, diff);
    } else {
      const dm = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
      if (dm) {
        let y = dm[3] ? +dm[3] : base.getFullYear();
        if (y < 100) y += 2000;
        day = new Date(y, +dm[2] - 1, +dm[1]);
        if (!dm[3] && day < base) day.setFullYear(y + 1);
      }
    }
  }
  if (!day) return null;
  if (hh === null) { const [dh, dmin] = defaultTime.split(':').map(Number); hh = dh; mm = dmin; }
  const out = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh, mm, 0, 0);
  // "hoje 8h" when it's already 10h, or bare "9h" in the past → tomorrow.
  if ((!s || s === 'hoje') && out <= ref && !/hoje/.test(strip(raw))) return addDays(out, 1);
  return out;
}

export function addDays(d: Date, n: number): Date {
  const r = new Date(d); r.setDate(r.getDate() + n); return r;
}

export type Repeat = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | string;

/** Maps Tasks-plugin style "every day"/"every week" (and PT) to a canonical repeat value. */
export function normalizeRepeat(s: string | null | undefined): Repeat | null {
  if (!s) return null;
  const v = strip(s).replace(/^every\s+|^todo\s+|^toda\s+|^todos os\s+|^todas as\s+/, '');
  if (/^(day|dia|diariamente|daily)$/.test(v)) return 'daily';
  if (/^(weekday|weekdays|dia util|dias uteis)$/.test(v)) return 'weekdays';
  if (/^(week|semana|semanal|weekly)$/.test(v)) return 'weekly';
  if (/^(month|mes|mensal|monthly)$/.test(v)) return 'monthly';
  if (/^(year|ano|anual|yearly)$/.test(v)) return 'yearly';
  if (/^[\d*/,\- ]+$/.test(v) && v.split(/\s+/).length >= 5) return v; // cron expression
  return null;
}

/** Next occurrence strictly after `after`, stepping from `from`. */
export async function nextOccurrence(repeat: Repeat, from: Date, after: Date): Promise<Date | null> {
  if (!['daily', 'weekdays', 'weekly', 'monthly', 'yearly'].includes(repeat)) {
    const { Cron } = await import('croner');
    try { return new Cron(repeat, { paused: true }).nextRun(after) ?? null; } catch { return null; }
  }
  let d = new Date(from);
  for (let guard = 0; guard < 10_000 && d <= after; guard++) d = stepOnce(repeat, d);
  if (d <= after) return null;
  return d;
}

export function stepOnce(repeat: Repeat, d: Date): Date {
  const r = new Date(d);
  switch (repeat) {
    case 'daily': r.setDate(r.getDate() + 1); break;
    case 'weekdays': do { r.setDate(r.getDate() + 1); } while (r.getDay() === 0 || r.getDay() === 6); break;
    case 'weekly': r.setDate(r.getDate() + 7); break;
    case 'monthly': r.setMonth(r.getMonth() + 1); break;
    case 'yearly': r.setFullYear(r.getFullYear() + 1); break;
    default: r.setDate(r.getDate() + 1);
  }
  return r;
}
