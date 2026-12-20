// A root line whose non-shell code text merely QUOTES a refused command is judged on its raw text
// alone: the quote names no command, the always-on refusals stay silent, and the stand-in sudo runs.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.integrations.credentials = true;

const { scratchDojo, HELPER, OPEN_SCOPE } = await import('../../tools/__tests__/scratch-dojo.js');
const { home, run, blocked } = await scratchDojo('granted-sudo-code-text', {}, { ...OPEN_SCOPE, grants });

const bin = path.join(home, 'fake-bin');
const ran = () => { try { return fs.readFileSync(path.join(bin, 'sudo.args'), 'utf8'); } catch { return ''; } };

beforeAll(() => {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/sudo.args"\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
});

describe("a granted helper's root line is not guessed inside code text", () => {
  it('a refused command quoted inside code text under sudo is not a command: the line runs', async () => {
    for (const script of [
      `sudo python3 -c "print('rm -rf /')"`,
      `sudo perl -e 'print "rm -rf /"'`,
      `sudo node -e 'console.log("rm -rf /")'`,
      `sudo awk 'BEGIN { system("rm -rf /") }'`,
    ]) {
      const out = await run(HELPER, 'shell', { script });
      expect(blocked(out), script).toBe(false);
    }
    const recorded = ran();
    expect(recorded).toContain('python3');
    expect(recorded).toContain('perl');
    expect(recorded).toContain('node');
    expect(recorded).toContain('awk');
  });
});
