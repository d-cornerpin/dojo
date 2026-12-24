// A saved login whose value holds a quote and a dollar sign reaches a script whole: the value travels to the child
// process by its environment, so the text the child runs carries a reference instead.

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
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { getDb } = await import('../../db/connection.js');
const dojo = await scratchDojo('quoted-value');

const written = (name: string) => fs.readFileSync(path.join(dojo.home, name), 'utf8');

beforeAll(async () => {
  await dojo.text(MAIN, 'credential_add', { service_name: 't', description: 'a test login', credentials: { pw: VALUE } });
});

describe('a saved value with quotes reaches a script whole', () => {
  it('a shell command writes exactly the value, quoted either way', async () => {
    for (const [name, quoted] of [['double', `"{{cred:t.pw}}"`], ['single', `'{{cred:t.pw}}'`]] as const) {
      const out = path.join(dojo.home, name);
      await dojo.text(MAIN, 'shell', { script: `printf '%s' ${quoted} > "${out}"` });
      expect(written(name)).toBe(VALUE);
    }
  });

  it('the audit row of that shell call holds no part of the value', async () => {
    const rows = getDb().prepare("SELECT target, detail FROM audit_log WHERE target LIKE '%printf%'").all();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows as Array<Record<string, unknown>>) {
      expect(String(row.target)).not.toContain(VALUE);
      expect(String(row.target)).not.toContain('b$c');
      expect(String(row.detail)).not.toContain(VALUE);
      expect(String(row.detail)).not.toContain('b$c');
    }
  });

  it('an AppleScript script carries the reference, and the value rides in the environment', async () => {
    await dojo.text(MAIN, 'applescript_run', { script: 'return "{{cred:t.pw}}"' });
    expect(spawned.length).toBe(1);
    const { program, opts } = spawned[0];
    expect(program).toBe('osascript');
    expect(String(opts.input)).toContain('(do shell script "printf %s \\"$DOJO_CRED_1\\"" without altering line endings)');
    expect(String(opts.input)).not.toContain(VALUE);
    const env = opts.env as Record<string, string> | undefined;
    expect(env?.DOJO_CRED_1).toBe(VALUE);
  });
});
