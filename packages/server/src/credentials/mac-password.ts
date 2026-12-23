// Asks this Mac whether sudo takes a typed password. The password goes on standard input only.

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** `refused`: store nothing and say this. `unchecked`: this Mac cannot prove a password, so say that. */
export interface MacCheck { works?: boolean; refused?: string; unchecked?: string }

const sudo = (args: string[], input = ''): Promise<{ ok: boolean; said: string }> => new Promise((done) => {
  const child = execFile('/usr/bin/sudo', args, { timeout: 15_000, killSignal: 'SIGKILL', env: { LC_ALL: 'C' } },
    (err, _out, stderr) => done({ ok: !err, said: String(stderr) }));
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
});

const touchIdAnswersSudo = (): boolean => ['/etc/pam.d/sudo_local', '/etc/pam.d/sudo'].some((file) => {
  try { return /^\s*auth\s.*pam_tid/m.test(readFileSync(file, 'utf8')); } catch { return false; }
});

const cannotCheck = (why: string): MacCheck => ({ unchecked: `Saved. This Mac can't check it, because sudo ${why}.` });

/** One try only: repeated wrong tries can lock an account. `-k` makes sudo ignore a remembered password. */
export async function checkMacPassword(password: string): Promise<MacCheck> {
  // Neither Mac is sent the password: its fingerprint window would time out a right one, or nothing reads it.
  if (touchIdAnswersSudo()) return cannotCheck('uses Touch ID here');
  if ((await sudo(['-k', '-n', '-v'])).ok) return cannotCheck('asks for no password here');
  const { ok, said } = await sudo(['-k', '-S', '-p', '', '-v'], `${password}\n`);
  if (ok) return { works: true };
  if (/not in the sudoers|may not run sudo/.test(said)) return { refused: 'This Mac user is not allowed to use sudo, so nothing was saved.' };
  if (/incorrect password|Sorry, try again/.test(said)) return { refused: "That isn't this Mac's password." };
  return { refused: 'The Mac did not answer the password check, so nothing was saved.' };
}
