// App-wide session: paired or not, and the app lifecycle wiring (sync loop, notifications, background).
import { createStore, onTablesChanged } from './store';
import { isPaired, onAfterSync, startSyncLoop } from './sync';
import { resetDatabase, db } from './db';
import { setToken } from './api';
import { resetClock } from './mutate';
import { registerBackgroundSync } from './background';
import { scheduleReschedule, setupNotifications } from './notifications';
import * as Notifications from 'expo-notifications';

export const session = createStore<{ paired: boolean; ready: boolean }>({ paired: false, ready: false });

export function initSession() {
  db();
  session.set({ paired: isPaired(), ready: true });
}

let stop: (() => void) | null = null;
let hooked = false;

export function startServices() {
  if (stop) return;
  if (!hooked) {
    hooked = true;
    onAfterSync((tables) => { if (!tables.size || tables.has('reminders') || tables.has('tasks')) scheduleReschedule(); });
    onTablesChanged((tables) => { if (tables.has('reminders') || tables.has('tasks')) scheduleReschedule(); });
  }
  stop = startSyncLoop();
  setupNotifications().then((ok) => { if (ok) scheduleReschedule(0); });
  registerBackgroundSync();
}

export function onPaired() {
  resetClock();
  session.set({ paired: true });
  startServices();
}

export async function unpair() {
  stop?.(); stop = null;
  await setToken(null);
  await Notifications.cancelAllScheduledNotificationsAsync().catch(() => {});
  resetDatabase();
  resetClock();
  db();
  session.set({ paired: false });
}
