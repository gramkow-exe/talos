// Bridges to the Tauri shell. Every call is a no-op in a plain browser (vite dev without Tauri).
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T | undefined> {
  if (!isTauri) return undefined;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export const native = {
  /**
   * Asks before a destructive action and waits for the answer. Inside Tauri `window.confirm` does not block (the
   * code after it ran first and the question showed up afterwards), so this uses the native dialog.
   */
  async confirm(message: string, okLabel = 'Excluir'): Promise<boolean> {
    if (!isTauri) return window.confirm(message);
    const { confirm } = await import('@tauri-apps/plugin-dialog');
    return confirm(message, { title: 'Talos', kind: 'warning', okLabel, cancelLabel: 'Cancelar' });
  },
  /** 0 generic, 1 alignment (snap), 2 level change (completion) */
  haptic: (kind: 0 | 1 | 2 = 0) => call('haptic', { kind }),
  quickLook: (path: string) => call('quick_look', { path }),
  share: (text: string, path = '') => call('share', { text, path }),
  authenticate: (reason: string) => call<boolean>('authenticate', { reason }).then((r) => r ?? true),
  dockBadge: (label: string) => call('dock_badge', { label }),
  accent: () => call<string | null>('system_accent'),
  toggleLauncher: () => call('toggle_launcher'),
  hideWindow: () => call('hide_window'),
  openMain: (route?: string) => call('open_main', { route }),
  async listen<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
    if (!isTauri) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    return listen<T>(event, (e) => cb(e.payload));
  },
  async openUrl(url: string) {
    if (!isTauri) { window.open(url, '_blank'); return; }
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  },
  async notify(title: string, body: string) {
    if (!isTauri) { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body }); return; }
    const n = await import('@tauri-apps/plugin-notification');
    if (!(await n.isPermissionGranted())) { if ((await n.requestPermission()) !== 'granted') return; }
    n.sendNotification({ title, body });
  },
  async startDragging() {
    if (!isTauri) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  },
};
