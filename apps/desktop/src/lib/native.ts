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
  titlebarDoubleClick: () => call('titlebar_double_click'),
  trafficLights: () => call<[number, number, number, number]>('traffic_lights'),
  // ── extensions ──
  extWindow: (label: string, open: boolean, opts: { kind?: number; x?: number; y?: number; w?: number; h?: number } = {}) =>
    call('ext_window', { label, open, kind: opts.kind ?? 0, x: opts.x ?? null, y: opts.y ?? null, w: opts.w ?? 300, h: opts.h ?? 200 }),
  notchInfo: () => call<[number, number, number, number]>('notch_info'),
  islandFrame: (w: number, h: number) => call('island_frame', { w, h }),
  volumeObserve: (on: boolean) => call('volume_observe', { on }),
  clackConfigure: (cfg: object) => call('clack_configure', { json: JSON.stringify(cfg) }),
  clackPreview: (preset: string) => call('clack_preview', { preset }),
  clackStats: () => call<string>('clack_stats').then((s) => (s ? JSON.parse(s) : null) as { today: number; total: number; week: number[] } | null),
  axTrusted: (prompt = false) => call<boolean>('ax_trusted', { prompt }).then((r) => r ?? true),
  openPrivacy: (pane: 'input' | 'accessibility' | 'automation') => call<void>('open_privacy', { pane }),
  micList: () => call<string>('mic_list').then((r) => (r ? JSON.parse(r) : []) as { id: string; name: string; bluetooth: boolean; builtin: boolean }[]),
  /** '' on success, otherwise a message for the user. id '' = auto (the Mac's own mic) */
  micStart: (id: string, system = true) => call<string>('mic_start', { id, system }).then((r) => r ?? 'Gravação só funciona no app.'),
  /** why the computer's sound isn't being recorded ('' when it is) */
  micSystemNote: () => call<string>('mic_system_note').then((r) => r ?? ''),
  screenRecordings: () => call<string>('screen_recordings').then((r) => (r ? JSON.parse(r) : []) as { path: string; name: string; created: number; size: number; duration: number }[]),
  screenThumb: (path: string) => call<string>('screen_thumb', { path }),
  screenReveal: (path: string) => call('screen_reveal', { path }),
  screenTrash: (path: string) => call<boolean>('screen_trash', { path }).then((r) => !!r),
  micPause: (on: boolean) => call('mic_pause', { on }),
  micLevel: () => call<number>('mic_level').then((r) => r ?? 0),
  micCurrent: () => call<string>('mic_current'),
  /** Give the default input back to the Mac's mic when a Bluetooth headset takes it (no call mode). */
  keepMacMic: (on: boolean) => call('keep_mac_mic', { on }),
  /** keep=true → the recorded m4a bytes */
  micStop: (keep: boolean) => call<ArrayBuffer>('mic_stop', { keep }),
  screens: () => call<string>('screen_list').then((r) => (r ? JSON.parse(r) : []) as { id: number; name: string; main: boolean }[]),
  /** '' when it started, otherwise a message for the user */
  screenStart: (id: number) => call<string>('screen_start', { id }).then((r) => r ?? 'Gravação de tela só funciona no app.'),
  /** path of the finished .mov ('' if nothing was recording) */
  screenStop: () => call<string>('screen_stop').then((r) => r ?? ''),
  musicState: () => call<string>('music_state'),
  musicArtwork: () => call<string>('music_artwork'),
  musicCommand: (cmd: string, arg?: number) => call('music_command', { cmd, arg: arg ?? null }),
  /** New incognito chat on claude.ai: 'text' sends `q`, 'voice' starts voice mode, 'new' just opens it. */
  claudeWeb: (mode: 'text' | 'voice' | 'new', q = '') => call('music_command', { cmd: `claude:${mode}:${q}`, arg: null }),
  musicObserve: (on: boolean) => call('music_observe', { on }),
  /** Emits to every Talos window (island, mini player…). */
  async broadcast(event: string, payload?: unknown) {
    if (!isTauri) return;
    const { emit } = await import('@tauri-apps/api/event');
    await emit(event, payload);
  },
  async startDragging() {
    if (!isTauri) return;
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  },
};
