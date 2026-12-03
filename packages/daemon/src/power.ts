import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { log } from './log.ts';

/**
 * True when the Mac is fully awake (display/graphics on). False during a "dark wake" — the short
 * maintenance wakes macOS does with the lid closed or while asleep (Power Nap, push, Time Machine…),
 * which last seconds before the Mac sleeps again. Starting work then means it freezes mid-run.
 * Off macOS, or if pmset fails, assumes awake.
 */
export function isFullWake(): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile('/usr/bin/pmset', ['-g', 'systemstate'], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(true);
      const m = String(stdout).match(/Capabilities are:([^\n]*)/);
      resolve(m ? /\bGraphics\b/.test(m[1]) : true);
    });
  });
}

/**
 * Like AbortSignal.timeout, but only time the Mac spends awake counts: a run that was frozen by sleep
 * doesn't time out the moment the Mac wakes up.
 */
export function awakeTimeout(ms: number, tickMs = 5000): { signal: AbortSignal; dispose: () => void } {
  const ctrl = new AbortController();
  let elapsed = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const t = Date.now();
    const d = t - last;
    last = t;
    // A gap much longer than the tick means the process was suspended (sleep): count one tick only.
    elapsed += d > tickMs * 4 ? tickMs : d;
    if (elapsed >= ms) {
      clearInterval(timer);
      ctrl.abort(new DOMException(`Timeout após ${Math.round(ms / 1000)}s`, 'TimeoutError'));
    }
  }, Math.min(tickMs, ms));
  timer.unref();
  return { signal: ctrl.signal, dispose: () => clearInterval(timer) };
}

/**
 * Keeps the Mac from idle-sleeping while runs are active (`caffeinate -i`). Closing the lid on
 * battery still sleeps the Mac — macOS doesn't allow preventing that.
 */
class KeepAwake {
  private holders = 0;
  private proc: ChildProcess | null = null;

  acquire() {
    this.holders++;
    if (this.proc || process.platform !== 'darwin') return;
    try {
      this.proc = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      this.proc.unref(); // never keeps the daemon (or a test) alive on its own
      this.proc.on('exit', () => { this.proc = null; });
      this.proc.on('error', (e) => { log.warn(`caffeinate: ${e.message}`); this.proc = null; });
    } catch (e: any) {
      log.warn(`caffeinate: ${e.message}`);
    }
  }

  release() {
    this.holders = Math.max(0, this.holders - 1);
    if (this.holders === 0 && this.proc) { this.proc.kill(); this.proc = null; }
  }
}

export const keepAwake = new KeepAwake();
