// Recurrence rules are stored as RFC 5545 RRULE strings. Cron expressions (legacy v1) are kept as `CRON:<expr>`.
const MAP: Record<string, string> = {
  daily: 'FREQ=DAILY',
  weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'FREQ=WEEKLY',
  monthly: 'FREQ=MONTHLY',
  yearly: 'FREQ=YEARLY',
};

export function legacyRepeatToRrule(repeat: string | null | undefined): string | null {
  if (!repeat) return null;
  if (MAP[repeat]) return MAP[repeat];
  if (/^[\d*/,\- ]+$/.test(repeat)) return `CRON:${repeat}`;
  return null;
}

export function rruleLabel(rrule: string | null | undefined): string | null {
  if (!rrule) return null;
  const inv = Object.entries(MAP).find(([, v]) => v === rrule)?.[0];
  const pt: Record<string, string> = { daily: 'Todo dia', weekdays: 'Dias úteis', weekly: 'Toda semana', monthly: 'Todo mês', yearly: 'Todo ano' };
  if (inv) return pt[inv];
  if (rrule.startsWith('CRON:')) return `Cron ${rrule.slice(5)}`;
  return rrule;
}
