// Minimal structured logger (stdout → ~/Library/Logs/Talos/daemon.log under launchd).
function out(level: string, msg: string, extra?: unknown) {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${msg}${extra !== undefined ? ' ' + safe(extra) : ''}`;
  (level === 'ERROR' ? console.error : console.log)(line);
}
function safe(v: unknown) {
  if (v instanceof Error) return v.stack ?? v.message;
  try { return JSON.stringify(v); } catch { return String(v); }
}
export const log = {
  info: (m: string, x?: unknown) => out('INFO', m, x),
  warn: (m: string, x?: unknown) => out('WARN', m, x),
  error: (m: string, x?: unknown) => out('ERROR', m, x),
  debug: (m: string, x?: unknown) => process.env.TALOS_DEBUG ? out('DEBUG', m, x) : undefined,
};
