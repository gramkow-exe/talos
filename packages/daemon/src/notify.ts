import { runProc } from './proc.ts';

/** Fallback notification used when the Talos app isn't connected. */
export async function osNotify(title: string, message: string, sound = false) {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 400);
  const script = `display notification "${esc(message)}" with title "Talos" subtitle "${esc(title)}"${sound ? ' sound name "Glass"' : ''}`;
  try { await runProc('/usr/bin/osascript', ['-e', script]); } catch { /* ignore */ }
}
