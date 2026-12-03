import { EventEmitter } from 'node:events';

export type TalosEvent =
  | { type: 'run.queued' | 'run.started' | 'run.finished' | 'run.updated'; run: any }
  | { type: 'step.started' | 'step.finished'; runId: string; step: any }
  | { type: 'step.log'; runId: string; stepId: string; nodeId: string; text: string }
  | { type: 'approval.requested' | 'approval.resolved'; approval: any }
  | { type: 'notify'; title: string; message: string; runId?: string; flowId?: string; sound?: boolean; kind?: 'reminder'; reminderId?: string; noteId?: string }
  | { type: 'notes.changed'; noteId?: string; deleted?: boolean }
  | { type: 'tasks.changed' | 'reminders.changed' }
  | { type: 'reminder.fired'; reminder: any }
  | { type: 'flows.changed' | 'integrations.changed' | 'skills.changed' }
  | { type: 'trigger.fired'; flowId: string; nodeId: string; catchUp?: boolean }
  | { type: 'runs.seen'; ids: string[] }
  | { type: 'chat.updated'; chat: any }
  | { type: 'chat.deleted' | 'chat.reset'; chatId: string }
  | { type: 'chat.message'; chatId: string; message: any }
  | { type: 'data.changed'; table: string; ids: string[]; seq: number }
  | { type: 'devices.changed' }
  | { type: 'chat.delta'; chatId: string; messageId: string; text: string; tools: any[] };

class Bus extends EventEmitter {
  publish(e: TalosEvent) { this.emit('event', e); }
  subscribe(fn: (e: TalosEvent) => void) { this.on('event', fn); return () => this.off('event', fn); }
}

export const bus = new Bus();
bus.setMaxListeners(100);
