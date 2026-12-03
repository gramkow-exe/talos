import { Cron } from 'croner';

export type CatchUpPolicy = 'run_once' | 'run_all' | 'skip';

export interface DueFire { at: Date; catchUp: boolean }

const ON_TIME_TOLERANCE_MS = 90_000;
const MAX_ITER = 20_000;
const MAX_RUN_ALL = 50;

/**
 * Occurrences of `cron` in (lastChecked, now] and which of them should fire.
 * Occurrences older than the tolerance are "missed" (Mac off / asleep / daemon down)
 * and are handled according to the catch-up policy and window.
 */
export function computeDue(
  cron: string, timezone: string | undefined, lastChecked: Date, now: Date,
  policy: CatchUpPolicy = 'run_once', windowHours = 24,
): DueFire[] {
  const job = new Cron(cron, { timezone: timezone || undefined, paused: true });
  const occ: Date[] = [];
  let cursor: Date | null = lastChecked;
  for (let i = 0; i < MAX_ITER; i++) {
    const next: Date | null = job.nextRun(cursor);
    if (!next || next.getTime() > now.getTime()) break;
    occ.push(next);
    cursor = next;
  }
  job.stop();
  if (!occ.length) return [];

  const onTime = occ.filter((d) => now.getTime() - d.getTime() <= ON_TIME_TOLERANCE_MS).map((at) => ({ at, catchUp: false }));
  const windowStart = now.getTime() - Math.max(0, windowHours) * 3600_000;
  const missed = occ.filter((d) => now.getTime() - d.getTime() > ON_TIME_TOLERANCE_MS && d.getTime() >= windowStart);

  if (!missed.length || policy === 'skip') return onTime;
  if (policy === 'run_all') return [...missed.slice(-MAX_RUN_ALL).map((at) => ({ at, catchUp: true })), ...onTime];
  // run_once: if something is on time anyway, that run covers the missed ones.
  if (onTime.length) return onTime;
  return [{ at: missed[missed.length - 1], catchUp: true }];
}

export function validateCron(cron: string, timezone?: string): string | null {
  try { new Cron(cron, { timezone: timezone || undefined, paused: true }).stop(); return null; } catch (e: any) { return e.message; }
}

export function nextRuns(cron: string, timezone: string | undefined, n = 3): string[] {
  try {
    const job = new Cron(cron, { timezone: timezone || undefined, paused: true });
    const r = job.nextRuns(n).map((d) => d.toISOString());
    job.stop();
    return r;
  } catch { return []; }
}
