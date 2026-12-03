import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { mkdirSync, existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = resolve(here, '../../..');
export const DAEMON_ROOT = resolve(here, '..');

export const DATA_DIR = process.env.TALOS_DATA_DIR || join(homedir(), 'Library/Application Support/Talos');
export const LOG_DIR = process.env.TALOS_LOG_DIR || join(homedir(), 'Library/Logs/Talos');
export const ARTIFACTS_DIR = join(DATA_DIR, 'artifacts');
export const ATTACHMENTS_DIR = join(DATA_DIR, 'attachments');
export const BROWSER_PROFILES_DIR = join(DATA_DIR, 'browser-profiles');
export const DB_PATH = process.env.TALOS_DB || join(DATA_DIR, 'talos.db');
export const TOKEN_PATH = join(DATA_DIR, 'token');
export const DB_V2_PATH = process.env.TALOS_DB_V2 || join(DATA_DIR, 'talos-v2.db');
export const SCHEMA_MARKER = join(DATA_DIR, 'active-schema');

/**
 * Which database the daemon runs on. v2 when `talos cutover v2` was done (marker file), when forced
 * with TALOS_SCHEMA=2, or on a fresh machine (no v1 database yet).
 */
export function activeSchema(): 1 | 2 {
  if (process.env.TALOS_SCHEMA === '1') return 1;
  if (process.env.TALOS_SCHEMA === '2') return 2;
  if (existsSync(SCHEMA_MARKER)) return readFileSync(SCHEMA_MARKER, 'utf8').trim() === '2' ? 2 : 1;
  return existsSync(DB_PATH) ? 1 : 2;
}
export const activeDbPath = () => (activeSchema() === 2 ? DB_V2_PATH : DB_PATH);
export const WORKSPACE_DIR = process.env.TALOS_WORKSPACE || join(REPO_ROOT, 'workspace');
export const PORT = Number(process.env.TALOS_PORT || 7777);
export const HOST = '127.0.0.1';

export const LAUNCH_AGENT_LABEL = 'com.talos.daemon';
export const LAUNCH_AGENT_PATH = join(homedir(), 'Library/LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);

export function ensureDirs() {
  for (const d of [DATA_DIR, LOG_DIR, ARTIFACTS_DIR, ATTACHMENTS_DIR, BROWSER_PROFILES_DIR]) mkdirSync(d, { recursive: true });
}

/** Local API token shared with the Mac app (file is user-only readable). */
export function getToken(): string {
  ensureDirs();
  if (existsSync(TOKEN_PATH)) return readFileSync(TOKEN_PATH, 'utf8').trim();
  const t = randomBytes(24).toString('hex');
  writeFileSync(TOKEN_PATH, t, { mode: 0o600 });
  chmodSync(TOKEN_PATH, 0o600);
  return t;
}
