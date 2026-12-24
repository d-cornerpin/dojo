// A saved-login name inside a longer quoted string of a script is still filled: the shell expands it inside single
// quotes too, and an AppleScript string joins the reference to the text round it.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

// The AppleScript spawn is observed here, not run: the test net refuses a real `osascript` by name.
const spawned: Array<{ program: string; opts: Record<string, unknown> }> = [];
vi.mock('../../agent/stop-bound-run.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runBoundToTheStop: async (program: string, _argv: readonly string[], opts: Record<string, unknown>) => { spawned.push({ program, opts }); return ''; },
}));

const VALUE = 'a"b$c\'d';
const SPACED = 'p w*';
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const dojo = await scratchDojo('quoted-string');

const written = (name: string) => fs.readFileSync(path.join(dojo.home, name), 'utf8');

beforeAll(async () => {
  await dojo.text(MAIN, 'credential_add', { service_name: 't', description: 'a test login', credentials: { pw: VALUE } });
  await dojo.text(MAIN, 'credential_add', { service_name: 'u', description: 'a spaced login', credentials: { pw: SPACED } });
});

describe('a saved login inside a quoted string is still filled', () => {
  it('a shell command writes the text round the name and the value, quoted either way', async () => {
    for (const [name, q] of [['single', "'"], ['double', '"']] as const) {
      const out = path.join(dojo.home, name);
      await dojo.text(MAIN, 'shell', { script: `printf '%s' ${q}Authorization: Bearer {{cred:t.pw}}${q} > "${out}"` });
      expect(written(name)).toBe(`Authorization: Bearer ${VALUE}`);
    }
  });

  it('a value with a space and a star reaches the command whole, bare, quoted, or after a comment with an apostrophe', async () => {
    const scripts = [
      `printf '[%s]' {{cred:u.pw}}`,
      `printf '[%s]' "{{cred:u.pw}}"`,
      `# don't forget the header\nprintf '[%s]' "Bearer {{cred:u.pw}}"`,
      `# let's go\nprintf '[%s]' 'Bearer {{cred:u.pw}}'`,
    ];
    for (const [i, script] of scripts.entries()) {
      const out = path.join(dojo.home, `spaced-${i}`);
      await dojo.text(MAIN, 'shell', { script: `${script} > "${out}"` });
      expect(written(`spaced-${i}`)).toBe(`[${i < 2 ? '' : 'Bearer '}${SPACED}]`);
    }
  });

  it('a name inside a command substitution, or after an escaped apostrophe, is filled by the quoting right round it', async () => {
    const scripts = [
      `printf '%s' "$(printf '%s' 'Bearer {{cred:t.pw}}')"`,
      `printf '%s' "$(printf '%s' '{{cred:t.pw}}')"`,
      `printf '%s' "$( (true); printf '%s' 'x' >/dev/null; echo $((1+1)) >/dev/null; printf '%s' 'Bearer {{cred:t.pw}}')"`,
      `printf '%s' "$(printf '%s' x >/dev/null)Bearer {{cred:t.pw}}"`,
      "printf '%s' \"`printf '%s' 'Bearer {{cred:t.pw}}'`\"",
      `cat <<EOF\n$(printf '%s' 'Bearer {{cred:t.pw}}')\nEOF\n`,
      `printf '%s' $'it\\'s {{cred:t.pw}}'`,
      `printf '%s' $'{{cred:t.pw}}'`,
      `printf '%s' 'Bearer '{{cred:t.pw}}''`,
    ];
    const filled = [];
    for (const [i, script] of scripts.entries()) {
      await dojo.text(MAIN, 'shell', { script: `{ ${script}\n} > "${path.join(dojo.home, `nested-${i}`)}"` });
      filled.push(written(`nested-${i}`).trimEnd());
    }
    const bearer = `Bearer ${VALUE}`;
    expect(filled).toEqual([bearer, VALUE, bearer, bearer, bearer, bearer, `it's ${VALUE}`, VALUE, bearer]);
  });

  it('an AppleScript string joins the reference to the text before it, and the value rides in the environment', async () => {
    await dojo.text(MAIN, 'applescript_run', { script: 'return "Bearer {{cred:t.pw}}"' });
    expect(spawned.length).toBe(1);
    const { program, opts } = spawned[0];
    expect(program).toBe('osascript');
    expect(String(opts.input)).toContain('"Bearer " & (do shell script "printf %s \\"$DOJO_CRED_1\\"" without altering line endings)');
    expect(String(opts.input)).not.toContain(VALUE);
    expect((opts.env as Record<string, string> | undefined)?.DOJO_CRED_1).toBe(VALUE);
  });
});
