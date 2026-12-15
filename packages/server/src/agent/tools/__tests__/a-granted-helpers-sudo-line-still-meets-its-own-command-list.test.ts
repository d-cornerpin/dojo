// A helper holding the saved-logins grant passes the role wall, yet the owner's deny rows still stand:
// `sudo *` refuses its sudo line on both doors, the stand-in sudo records nothing, and it is open otherwise.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.integrations.credentials = true;

const { scratchDojo, HELPER, OPEN_SCOPE } = await import('./scratch-dojo.js');
const { home, run, blocked } = await scratchDojo('granted-sudo-rows', {}, {
  ...OPEN_SCOPE, shell_deny: ['sudo *'], exec_deny: ['sudo *'], grants,
});

const bin = path.join(home, 'fake-bin');
const ran = () => { try { return fs.readFileSync(path.join(bin, 'sudo.args'), 'utf8'); } catch { return ''; } };

beforeAll(() => {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/sudo.args"\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
});

describe("a granted helper's sudo line still meets its own command list", () => {
  it('the shell door refuses the sudo line and the stand-in records nothing', async () => {
    const out = await run(HELPER, 'shell', { script: 'sudo -n ls' });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('Command denied by agent policy');
    expect(ran()).toBe('');
  });
  it('the exec door refuses the sudo argv with the same words', async () => {
    const out = await run(HELPER, 'exec', { argv: ['sudo', 'ls'] });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('Command denied by agent policy');
    expect(ran()).toBe('');
  });
  it('the helper is otherwise open: a plain ls runs', async () => {
    const out = await run(HELPER, 'shell', { script: 'ls' });
    expect(blocked(out)).toBe(false);
  });
});
