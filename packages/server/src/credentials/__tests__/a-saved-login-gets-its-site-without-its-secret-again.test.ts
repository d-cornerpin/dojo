// A login saved before the site rule holds no site, so a web_fetch of it is refused and the agent cannot repair it
// by hand. `credential_update` takes the site on its own: the saved payload is read, only its site changes, and
// the agent never holds the value. Moving a site that is already saved is a replacement, so it takes overwrite.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

const fetched: string[] = [];
const VALUE = 'zq9-site-bound-value-42';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../router/selector.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  selectModel: () => ({ modelId: 'light-test' }),
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'ok' }),
}));

const dojo = await scratchDojo('cred-site-repair');
const { getDb } = await import('../../db/connection.js');

describe('a saved login gets its site without giving up its secret again', () => {
  it('a login saved without a site takes the site, and a web_fetch of it then runs with the value', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'siteless', description: 'a login with no site', credentials: { key: VALUE } });
    const receipt = await dojo.text(MAIN, 'credential_update', { service_name: 'siteless', site: 'example.com' });
    expect(receipt).not.toContain(VALUE);

    const out = path.join(dojo.home, 'used.txt');
    await dojo.text(MAIN, 'shell', { script: `printf %s '{{cred:siteless.key}}' > "${out}"` });
    expect(fs.readFileSync(out, 'utf-8')).toBe(VALUE);

    vi.stubGlobal('fetch', async (url: string) => { fetched.push(url); return new Response('page', { status: 200, headers: { 'content-type': 'text/plain' } }); });
    const text = await dojo.text(MAIN, 'web_fetch', { url: 'https://example.com/?k={{cred:siteless.key}}', prompt: 'anything' });
    expect(text).not.toContain(VALUE);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain(VALUE);
  });

  it('moving a saved site without overwrite is refused, and the old site still works', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'moved', description: 'a login on one site', credentials: { key: VALUE, site: 'first.example.org' } });
    const refused = await dojo.text(MAIN, 'credential_update', { service_name: 'moved', site: 'second.example.org' });
    expect(refused).toMatch(/A credential is already stored under "moved"/);
    expect(refused).toMatch(/overwrite=true/);

    vi.stubGlobal('fetch', async (url: string) => { fetched.push(url); return new Response('page', { status: 200, headers: { 'content-type': 'text/plain' } }); });
    await dojo.text(MAIN, 'web_fetch', { url: 'https://first.example.org/?k={{cred:moved.key}}', prompt: 'anything' });
    expect(fetched[fetched.length - 1]).toContain(VALUE);
  });

  it('moving a saved site with overwrite=true changes it', async () => {
    await dojo.text(MAIN, 'credential_update', { service_name: 'moved', site: 'second.example.org', overwrite: true });
    const refused = await dojo.text(MAIN, 'web_fetch', { url: 'https://first.example.org/?k={{cred:moved.key}}', prompt: 'anything' });
    expect(refused).toMatch(/The saved login "moved" is saved for the site "second.example.org"/);
    expect(refused).toMatch(/Nothing was run/);

    await dojo.text(MAIN, 'web_fetch', { url: 'https://www.second.example.org/?k={{cred:moved.key}}', prompt: 'anything' });
    expect(fetched[fetched.length - 1]).toContain(VALUE);
  });

  it('a new value and its site given together are both saved', async () => {
    await dojo.text(MAIN, 'credential_update', { service_name: 'moved', credentials: { key: 'zq9-rotated-value-43' }, site: 'third.example.org', overwrite: true });
    await dojo.text(MAIN, 'web_fetch', { url: 'https://third.example.org/?k={{cred:moved.key}}', prompt: 'anything' });
    expect(fetched[fetched.length - 1]).toBe('https://third.example.org/?k=zq9-rotated-value-43');
  });

  it('only a replaced value is recorded as destroyed, never a site that was set or moved', () => {
    const rows = getDb().prepare("SELECT target FROM audit_log WHERE target LIKE 'credential_overwrite:%'").all();
    expect(rows).toEqual([{ target: 'credential_overwrite:moved' }]);
  });
});
