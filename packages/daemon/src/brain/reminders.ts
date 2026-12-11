// Fires due reminders: native macOS notification (via the app or osascript fallback) and ntfy push.
import { bus } from '../events.ts';
import { log } from '../log.ts';
import type { Store } from '../store.ts';
import type { BrainStore, Reminder } from './store.ts';
import { nextOccurrence } from './dates.ts';
import { randomBytes } from 'node:crypto';

export interface NtfySettings { enabled: boolean; server: string; topic: string; token?: string; priority?: number }
export const DEFAULT_NTFY: NtfySettings = { enabled: true, server: 'https://ntfy.sh', topic: '', priority: 4 };

/** ntfy.sh topics are public: anyone who knows the name can read and post. Use an unguessable one per install. */
export function randomNtfyTopic(): string {
  return `talos-${randomBytes(12).toString('base64url')}`;
}

export function ntfySettings(store: Store): NtfySettings {
  const saved = store.getSetting<Partial<NtfySettings>>('ntfy', {});
  if (saved.topic) return { ...DEFAULT_NTFY, ...saved };
  const s = { ...DEFAULT_NTFY, ...saved, topic: randomNtfyTopic() };
  store.setSetting('ntfy', s);
  return s;
}

export type Sender = (s: NtfySettings, msg: { title: string; message: string; tags?: string[]; click?: string }) => Promise<void>;

export const sendNtfy: Sender = async (s, msg) => {
  if (!s.enabled || !s.topic) return;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (s.token) headers.Authorization = `Bearer ${s.token}`;
  const res = await fetch(s.server.replace(/\/+$/, '') + '/', {
    method: 'POST', headers, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ topic: s.topic, title: msg.title, message: msg.message || ' ', tags: msg.tags ?? ['bell'], priority: s.priority ?? 4, ...(msg.click ? { click: msg.click } : {}) }),
  });
  if (!res.ok) throw new Error(`ntfy respondeu ${res.status}: ${(await res.text()).slice(0, 200)}`);
};

const LATE_MS = 2 * 60_000;
const STALE_MS = 24 * 3_600_000;

export class ReminderService {
  private brain: BrainStore; private store: Store; private send: Sender;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(brain: BrainStore, store: Store, send: Sender = sendNtfy) {
    this.brain = brain; this.store = store; this.send = send;
  }

  start(intervalMs = 15_000) {
    this.tick().catch((e) => log.warn('lembretes', e.message));
    this.timer = setInterval(() => this.tick().catch((e) => log.warn('lembretes', e.message)), intervalMs);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Fires everything due at `at`. Returns the reminders fired (for tests). */
  async tick(at = new Date()): Promise<Reminder[]> {
    if (this.busy) return [];
    this.busy = true;
    const fired: Reminder[] = [];
    try {
      for (const r of this.brain.dueReminders(at)) {
        const lateBy = at.getTime() - new Date(r.remindAt).getTime();
        const stale = lateBy > STALE_MS;
        if (!stale) { await this.fire(r, lateBy > LATE_MS); fired.push(r); }
        await this.advance(r, at);
      }
    } finally { this.busy = false; }
    if (fired.length) bus.publish({ type: 'reminders.changed' });
    return fired;
  }

  private async advance(r: Reminder, at: Date) {
    if (r.repeat && !r.taskId) {
      const next = await nextOccurrence(r.repeat, new Date(r.remindAt), at);
      if (next) { this.brain.updateReminder(r.id, { remindAt: next.toISOString(), status: 'pending', firedAt: at.toISOString() }); return; }
    }
    this.brain.updateReminder(r.id, { status: 'fired', firedAt: at.toISOString() });
  }

  async fire(r: Reminder, late = false) {
    const when = new Date(r.remindAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const title = r.title || 'Lembrete';
    const message = [late ? `Atrasado (era ${when})` : '', r.body && r.body !== r.title ? r.body : ''].filter(Boolean).join(' · ');
    bus.publish({ type: 'notify', title: `⏰ ${title}`, message: message || when, sound: true, kind: 'reminder', reminderId: r.id, noteId: r.noteId ?? undefined });
    bus.publish({ type: 'reminder.fired', reminder: r });
    const s = ntfySettings(this.store);
    try { await this.send(s, { title: `⏰ ${title}`, message: message || when, tags: ['alarm_clock'] }); }
    catch (e: any) { log.warn(`ntfy falhou: ${e.message}`); }
  }
}
