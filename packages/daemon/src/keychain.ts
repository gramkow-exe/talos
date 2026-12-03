import { runProc } from './proc.ts';

// Secrets live in the macOS login Keychain (service "talos"), never in SQLite or exports.
// Writes go through `security -i` over stdin so the secret never appears in the process list.
const SERVICE = 'talos';

function quote(s: string) { return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; }

export async function setSecret(account: string, value: string): Promise<void> {
  if (/[\n\r]/.test(value)) throw new Error('Segredo não pode conter quebras de linha');
  const cmd = `add-generic-password -U -s ${quote(SERVICE)} -a ${quote(account)} -l ${quote('Talos: ' + account)} -w ${quote(value)}\n`;
  const r = await runProc('/usr/bin/security', ['-i'], { input: cmd });
  if (r.code !== 0 || /error/i.test(r.stderr)) throw new Error(`Keychain: ${r.stderr.trim() || 'falha ao salvar'}`);
}

export async function getSecret(account: string): Promise<string | null> {
  const r = await runProc('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w']);
  return r.code === 0 ? r.stdout.replace(/\n$/, '') : null;
}

export async function deleteSecret(account: string): Promise<void> {
  await runProc('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', account]);
}
