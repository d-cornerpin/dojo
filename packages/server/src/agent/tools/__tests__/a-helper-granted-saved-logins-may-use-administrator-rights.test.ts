// A helper holding the saved-logins grant runs administrator rights: sudo with a saved login, and an AppleScript that
// asks for administrator privileges. Without the grant both are refused, and the refusal names the grant to ask for.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.integrations.credentials = true;
grants.tools.categories = [...(grants.tools.categories as string[]), 'Agent Credentials (encrypted API keys / tokens the agent uses to call services)'];

const { scratchDojo, MAIN, HELPER, OPEN_SCOPE } = await import('./scratch-dojo.js');
const { home, run, text, blocked } = await scratchDojo('sudo-granted', {}, { ...OPEN_SCOPE, grants });
const { getDb } = await import('../../../db/connection.js');

const bin = path.join(home, 'fake-bin');
const ran = (prog: string) => { try { return fs.readFileSync(path.join(bin, `${prog}.args`), 'utf8'); } catch { return ''; } };
const FAKE_SUDO = [
  '#!/bin/sh', 'echo "$@" >> "$(dirname "$0")/sudo.args"', 'IFS= read -r pw',
  '[ "$pw" = "pw-12" ] && { echo "ran as root"; exit 0; }',
  'echo "sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper" >&2',
  'echo "sudo: a password is required" >&2', 'exit 1', '',
].join('\n');
const PIPED_SUDO = "printf '%s\\n' \"{{cred:mac.password}}\" | sudo -S ls";
const ADMIN_LINE = `osascript -e 'do shell script "ls" with administrator privileges'`;

beforeAll(async () => {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sudo'), FAKE_SUDO, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'osascript'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/osascript.args"\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  await text(MAIN, 'credential_add', { service_name: 'mac', description: 'the Mac password', credentials: { password: 'pw-12' } });
});

describe('a helper granted saved logins may use administrator rights', () => {
  it('the granted helper runs sudo with the saved Mac login', async () => {
    const out = await text(HELPER, 'shell', { script: PIPED_SUDO });
    expect(out).toContain('ran as root');
    expect(ran('sudo')).toContain('ls');
    expect(out).not.toContain('pw-12');
  });

  it('the granted helper runs an AppleScript with administrator privileges', async () => {
    const out = await run(HELPER, 'shell', { script: ADMIN_LINE });
    expect(blocked(out)).toBe(false);
    expect(ran('osascript')).toContain('administrator privileges');
  });

  it('without the grant both lines are refused, and the grant to ask for is named', async () => {
    grants.integrations.credentials = false;
    getDb().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...OPEN_SCOPE, grants }), HELPER);
    const sudoRan = ran('sudo');
    const osascriptRan = ran('osascript');
    for (const script of ['sudo -n ls', ADMIN_LINE]) {
      const out = await run(HELPER, 'shell', { script });
      expect(blocked(out), `expected refusal for: ${script}`).toBe(true);
      expect(JSON.stringify(out)).toContain('saved-logins grant');
    }
    expect(ran('sudo')).toBe(sudoRan);
    expect(ran('osascript')).toBe(osascriptRan);
  });

  it('the main agent runs the same sudo line as always', async () => {
    const out = await text(MAIN, 'shell', { script: PIPED_SUDO });
    expect(out).toContain('ran as root');
  });
});
