// A saved login is used by its name: credential_get shows the name, never the value, and a command that
// carries the name runs with the value the Dojo fills in.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const VALUE = 'zq9-plain-weather-value-42';
const dojo = await scratchDojo('cred-by-name');

describe('a command using a saved key by name runs with the value', () => {
  it('credential_get gives the name, and the command gets the value', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'weather', description: 'a test key', credentials: { api_key: VALUE } });
    const got = await dojo.text(MAIN, 'credential_get', { service_name: 'weather' });
    expect(got).toContain('{{cred:weather.api_key}}');
    expect(got).not.toContain(VALUE);

    const out = path.join(dojo.home, 'used.txt');
    await dojo.text(MAIN, 'shell', { script: `printf %s '{{cred:weather.api_key}}' > "${out}"` });
    expect(fs.readFileSync(out, 'utf-8')).toBe(VALUE);
  });

  it('a name that matches no saved login is a plain error, and nothing runs', async () => {
    const out = path.join(dojo.home, 'never.txt');
    const r = await dojo.run(MAIN, 'shell', { script: `printf %s '{{cred:wether.api_key}}' > "${out}"` });
    const text = (await import('../../agent/tools/index.js')).toolResultOf(r).content;
    expect(text).toMatch(/No saved login "wether" has a field "api_key"/);
    expect(text).toMatch(/Nothing was run/);
    expect(fs.existsSync(out)).toBe(false);
  });
});
