// The shell reading survives: a refused command inside a `sudo bash -c` body, and the same command
// quoted inside a `sudo osascript -e` body, still meet the always-on refusals one interpreter deeper.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.integrations.credentials = true;

const { scratchDojo, HELPER, OPEN_SCOPE } = await import('../../tools/__tests__/scratch-dojo.js');
const { home, run, blocked } = await scratchDojo('granted-sudo-bash-read', {}, { ...OPEN_SCOPE, grants });

const bin = path.join(home, 'fake-bin');
const ran = () => { try { return fs.readFileSync(path.join(bin, 'sudo.args'), 'utf8'); } catch { return ''; } };

beforeAll(() => {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/sudo.args"\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
});

describe("a granted helper's sudo bash -c is still read", () => {
  it('a refused command inside a sudo bash -c body is refused and nothing runs', async () => {
    const out = await run(HELPER, 'shell', { script: 'sudo bash -c "rm -rf /"' });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('Global deny');
    expect(ran()).toBe('');
  });
  it('the same command quoted inside a sudo osascript body is refused and nothing runs', async () => {
    const out = await run(HELPER, 'shell', { script: `sudo osascript -e 'do shell script "rm -rf /"'` });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('Global deny');
    expect(ran()).toBe('');
  });
  it('a quote carried between escaped quotes in a sudo osascript body does not hide the command', async () => {
    const script = String.raw`sudo osascript -e 'do shell script "echo \"'\''\"; rm -rf /; echo \"'\''\""'`;
    const out = await run(HELPER, 'shell', { script });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('Global deny');
    expect(ran()).toBe('');
  });
  it('a backslash carried through an AppleScript string does not hide the command', async () => {
    const out = await run(HELPER, 'shell', { script: String.raw`sudo osascript -e 'do shell script "r\\m -rf /"'` });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).toContain('Global deny');
    expect(ran()).toBe('');
  });
});
