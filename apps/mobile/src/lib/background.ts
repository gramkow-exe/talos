// Background sync (iOS BGTaskScheduler / Android WorkManager through expo-background-task): pushes the
// outbox, pulls changes and reschedules local notifications while the app is closed.
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

export const SYNC_TASK = 'talos-background-sync';

TaskManager.defineTask(SYNC_TASK, async () => {
  try {
    const { isPaired, syncNow } = await import('./sync');
    if (!isPaired()) return BackgroundTask.BackgroundTaskResult.Success;
    await syncNow();
    const { rescheduleReminders } = await import('./notifications');
    await rescheduleReminders();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundSync() {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) return;
    if (!(await TaskManager.isTaskRegisteredAsync(SYNC_TASK))) await BackgroundTask.registerTaskAsync(SYNC_TASK, { minimumInterval: 15 });
  } catch { /* not available (simulator / restricted) */ }
}
