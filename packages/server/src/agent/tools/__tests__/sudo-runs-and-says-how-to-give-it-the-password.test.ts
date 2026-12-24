// A sudo or admin-dialog line always runs for the main agent; when sudo wants a password the result says how to give
// it the saved one, and that value never shows. A fake sudo and osascript lead PATH: nothing real runs as root.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { home, text } = await scratchDojo('sudo-runs');
const { getDb } = await import('../../../db/connection.js');
const { readLogFiles, setLogScrub } = await import('../../../logger.js');
const { redactText } = await import('../../../inspect/redact.js');

const bin = path.join(home, 'fake-bin');
const ran = (prog: string) => { try { return fs.readFileSync(path.join(bin, `${prog}.args`), 'utf8'); } catch { return ''; } };
const FAKE_SUDO = [
  '#!/bin/sh', 'echo "$@" >> "$(dirname "$0")/sudo.args"', 'IFS= read -r pw',
  '[ "$pw" = "pw-12" ] && { echo "ran as root"; exit 0; }',
  'echo "sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper" >&2',
  'echo "sudo: a password is required" >&2', 'exit 1', '',
].join('\n');

beforeAll(async () => {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sudo'), FAKE_SUDO, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'osascript'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/osascript.args"\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  setLogScrub((t, agentId) => redactText(t, agentId ? [agentId] : []));
  await text(MAIN, 'credential_add', { service_name: 'mac', description: 'the Mac password', credentials: { password: 'pw-12' } });
});

describe('sudo runs and says how to give it the password', () => {
  it('a sudo line runs, and the result says how to use the saved Mac password', async () => {
    const out = await text(MAIN, 'shell', { script: 'sudo ls /var/root' });
    expect(ran('sudo')).toContain('ls /var/root');
    expect(out).toContain('"Let your agent use sudo" in Settings, Security');
    expect(out).toContain("printf '%s\\n' \"{{cred:mac.password}}\" | sudo -S <the command>");
  });
  it('the saved password typed in by the Dojo works and never shows', async () => {
    const out = await text(MAIN, 'shell', { script: "printf '%s\\n' \"{{cred:mac.password}}\" | sudo -S ls" });
    expect(out).toContain('ran as root');
    const audit = JSON.stringify(getDb().prepare("SELECT target, detail FROM audit_log WHERE target LIKE '%sudo -S ls%'").all());
    const lines = readLogFiles().join('').split('\n').filter((l) => l.includes('sudo -S ls'));
    expect(audit).toContain('sudo -S ls');
    expect(lines.length).toBeGreaterThan(0);
    for (const where of [out, audit, ...lines]) expect(where).not.toContain('pw-12');
  });
  it('a sudo line from exec is told to run the piped line with the shell tool', async () => {
    const out = await text(MAIN, 'exec', { argv: ['sudo', 'ls', '/var/root'] });
    expect(out).toContain('shell tool');
    expect(out).toContain("printf '%s\\n' \"{{cred:mac.password}}\" | sudo -S <the command>");
  });
  it('sudo -n and the admin dialog are no longer refused before running', async () => {
    expect(await text(MAIN, 'shell', { script: 'sudo -n true' })).not.toContain('Not run');
    await text(MAIN, 'shell', { script: `osascript -e 'do shell script "true" with administrator privileges'` });
    expect(ran('osascript')).toContain('administrator privileges');
  });
});
