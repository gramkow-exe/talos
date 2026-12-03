// Fires due reminders from the v2 `reminders` table: desktop notification (via the app, or the
// osascript fallback) + ntfy push. Status changes go through the repo, so phones see them too
// (phones also schedule their own local notifications, so they ring even with the Mac off).
import { nextDate } from '@talos/core';
import { bus } from '../events.ts';
import { log } from '../log.ts';
import type { Store } from '../store.ts';
import { ntfySettings, sendNtfy, type Sender } from '../brain/reminders.ts';
import type { BrainV2 } from './brain.ts';

const LATE_MS = 2 * 60_000;
const STALE_MS = 24 * 3_600_000;

export class ReminderServiceV2 {
  private brain: BrainV2; private store: Store; private send: Sender;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(brain: BrainV2, store: Store, send: Sender = sendNtfy) { this.brain = brain; this.store = store; this.send = send; }

  start(intervalMs = 15_000) {
    const run = () => this.tick().catch((e) => log.warn('lembretes', e.message));
    run();
    this.timer = setInterval(run, intervalMs);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async tick(at = new Date()) {
    if (this.busy) return [];
    this.busy = true;
    const fired: any[] = [];
    try {
      for (const r of this.brain.dueReminders(at)) {
        const lateBy = at.getTime() - new Date(r.remind_at).getTime();
        if (lateBy <= STALE_MS) { await this.fire(r, lateBy > LATE_MS); fired.push(r); }
        this.advance(r, at);
      }
    } finally { this.busy = false; }
    return fired;
  }

  private advance(r: any, at: Date) {
    const repo = this.brain.repo;
    // Standalone repeating reminders move to their next occurrence; task reminders follow the task.
    if (r.rrule && !r.target_id) {
      const t = new Date(r.remind_at);
      const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      let next = nextDate(r.rrule, day(t), day(at));
      if (next) {
        const [y, m, d] = next.split('-').map(Number);
        const n = new Date(t); n.setFullYear(y, m - 1, d);
        if (n <= at) n.setDate(n.getDate() + 1);
        repo.upsert('reminders', r.id, { remind_at: n.toISOString(), status: 'pending', fired_at: at.toISOString() });
        return;
      }
    }
    repo.upsert('reminders', r.id, { status: 'fired', fired_at: at.toISOString() });
  }

  async fire(r: any, late = false) {
    const when = new Date(r.remind_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const title = r.title || 'Lembrete';
    const message = [late ? `Atrasado (era ${when})` : '', r.body && r.body !== r.title ? r.body : ''].filter(Boolean).join(' · ');
    bus.publish({ type: 'notify', title: `⏰ ${title}`, message: message || when, sound: true, kind: 'reminder', reminderId: r.id });
    bus.publish({ type: 'reminder.fired', reminder: r });
    try { await this.send(ntfySettings(this.store), { title: `⏰ ${title}`, message: message || when, tags: ['alarm_clock'] }); }
    catch (e: any) { log.warn(`ntfy falhou: ${e.message}`); }
  }
}
