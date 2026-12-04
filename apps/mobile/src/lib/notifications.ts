// Local notifications for every pending reminder in the local DB, so they fire with the Mac off.
// Rescheduled after each sync and each local change to tasks/reminders. Actions: Concluir / Adiar 10 min.
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { all, type Row } from './db';
import { completeReminder, snoozeReminder } from './actions';

const CATEGORY = 'reminder';
const MAX_SCHEDULED = 60; // iOS keeps at most 64 pending local notifications

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

let setupDone = false;
export async function setupNotifications(): Promise<boolean> {
  if (!setupDone) {
    setupDone = true;
    await Notifications.setNotificationCategoryAsync(CATEGORY, [
      { identifier: 'done', buttonTitle: 'Concluir', options: { opensAppToForeground: false } },
      { identifier: 'snooze', buttonTitle: 'Adiar 10 min', options: { opensAppToForeground: false } },
    ]).catch(() => {});
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('reminders', { name: 'Lembretes', importance: Notifications.AndroidImportance.HIGH }).catch(() => {});
    }
  }
  const p = await Notifications.getPermissionsAsync();
  if (p.granted) return true;
  if (!p.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

let timer: ReturnType<typeof setTimeout> | null = null;
export function scheduleReschedule(delay = 800) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; rescheduleReminders().catch(() => {}); }, delay);
}

export async function rescheduleReminders() {
  const perm = await Notifications.getPermissionsAsync();
  if (!perm.granted) return;
  const now = new Date().toISOString();
  const rows = all<Row>(`SELECT r.*, t.title AS task_title, t.status AS task_status FROM reminders r
    LEFT JOIN tasks t ON r.target_type = 'task' AND t.id = r.target_id
    WHERE r.deleted_at IS NULL AND r.status = 'pending' AND coalesce(r.snoozed_until, r.remind_at) > ?
    AND (t.id IS NULL OR (t.deleted_at IS NULL AND t.status = 'todo'))
    ORDER BY coalesce(r.snoozed_until, r.remind_at) LIMIT ?`, now, MAX_SCHEDULED);
  const want = new Map<string, Row>();
  for (const r of rows) want.set(`${r.id}@${r.snoozed_until ?? r.remind_at}`, r);
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const have = new Set<string>();
  for (const n of scheduled) {
    if (want.has(n.identifier)) have.add(n.identifier);
    else await Notifications.cancelScheduledNotificationAsync(n.identifier);
  }
  for (const [identifier, r] of want) {
    if (have.has(identifier)) continue;
    const at = new Date(r.snoozed_until ?? r.remind_at);
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: {
        title: r.task_title ?? r.title ?? 'Lembrete',
        body: r.body || (r.target_type === 'task' ? 'Tarefa' : ''),
        sound: 'default',
        categoryIdentifier: CATEGORY,
        data: { reminderId: r.id, targetType: r.target_type, targetId: r.target_id },
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, ...(Platform.OS === 'android' ? { channelId: 'reminders' } : {}) },
    }).catch(() => {});
  }
}

/** Handles a tap or an action button. Returns the route to open (or null). */
export function handleNotificationResponse(resp: Notifications.NotificationResponse): string | null {
  const data = resp.notification.request.content.data as { reminderId?: string; targetType?: string; targetId?: string } | undefined;
  if (!data?.reminderId) return null;
  if (resp.actionIdentifier === 'done') { completeReminder(data.reminderId); return null; }
  if (resp.actionIdentifier === 'snooze') { snoozeReminder(data.reminderId, 10); return null; }
  if (data.targetType === 'task' && data.targetId) return `/task/${data.targetId}`;
  return '/';
}
