import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

/** PATH that works under launchd (which starts with a minimal PATH). */
export function richPath(): string {
  const home = homedir();
  const extra = [
    `${home}/.local/bin`, '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin',
    dirname(process.execPath), `${home}/.bun/bin`, `${home}/.cargo/bin`,
    '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ];
  const cur = (process.env.PATH ?? '').split(':').filter(Boolean);
  return [...new Set([...cur, ...extra])].join(':');
}

export interface RunProcOptions {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  timeoutMs?: number;
}

export interface ProcResult { code: number | null; stdout: string; stderr: string; signal: string | null }

export function runProc(cmd: string, args: string[], opts: RunProcOptions = {}): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd || homedir(),
      env: { ...process.env, PATH: richPath(), ...(opts.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = '';
    const kill = () => { if (!child.killed) { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3000).unref(); } };
    const onAbort = () => kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = opts.timeoutMs ? setTimeout(kill, opts.timeoutMs) : null;
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; if (stdout.length > 5_000_000) stdout = stdout.slice(-5_000_000); opts.onStdout?.(d); });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; if (stderr.length > 1_000_000) stderr = stderr.slice(-1_000_000); opts.onStderr?.(d); });
    child.on('error', (e) => { if (timer) clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort); reject(e); });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, signal });
    });
    if (opts.input !== undefined) child.stdin.end(opts.input); else child.stdin.end();
  });
}

export async function which(bin: string): Promise<string | null> {
  if (bin.includes('/')) return bin;
  try {
    const r = await runProc('/usr/bin/which', [bin]);
    return r.code === 0 ? r.stdout.trim() : null;
  } catch { return null; }
}
