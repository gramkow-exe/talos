import { dayLabel, fromYmd } from '@talos/ui';
const MO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
/** "3 dez" */
export const dayMonth = (ymd: string) => { const d = fromYmd(ymd); return `${d.getDate()} ${MO[d.getMonth()]}`; };
/** "Hoje · 3 dez", "Amanhã · 4 dez", "Sábado · 6 dez" */
export const sectionLabel = (ymd: string) => { const l = dayLabel(ymd); return l.includes(',') ? l : `${l} · ${dayMonth(ymd)}`; };
export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
export const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** "qui., 3 de dez. 09:00" style short date-time */
export const shortDateTime = (d: Date) => `${dayLabel(ymdLocal(d))} ${hhmm(d)}`;
