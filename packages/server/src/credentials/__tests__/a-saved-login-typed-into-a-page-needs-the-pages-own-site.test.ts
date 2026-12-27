// A saved login with a `site` field is typed into a browser page only when the page that is open is on that site;
// a page on another host, or no page at all, is refused before anything is typed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

const page = vi.hoisted(() => ({ address: null as string | null, typed: [] as string[] }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/browser.js', () => ({
  openPageAddress: () => page.address,
}));
vi.mock('../../agent/browser/live.js',async original=>({
  ...await original<typeof import('../../agent/browser/live.js')>(),
  executeLive: async (_agentId: string, args: { action: string; text?: string }) => {
    if (args.action === 'type') page.typed.push(args.text ?? '');
    return {content:'ok',isError:false};
  },
}));

const VALUE = 'zq9-site-bound-value-42';
const PLAIN = 'zq9-plain-value-77';

const dojo = await scratchDojo('cred-page-site');
const type = (text: string) => dojo.text(MAIN, 'web_browse', { action: 'type', selector: 'input', text });

describe('a saved login typed into a page needs the page own site', () => {
  beforeEach(() => { page.address = null; page.typed = []; });

  it('a page on the login site types the value', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'site', description: 'a test login', credentials: { password: VALUE, site: 'example.com' } });
    page.address = 'https://example.com/sign-in';
    await type('{{cred:site.password}}');
    expect(page.typed).toEqual([VALUE]);
  });

  it('a page on another host is refused and nothing is typed', async () => {
    page.address = 'https://elsewhere.example.net/sign-in';
    const refused = await type('{{cred:site.password}}');
    expect(refused).toMatch(/The saved login "site" is saved for the site "example.com" and is filled only into an address on that site/);
    expect(refused).toMatch(/Nothing was run/);
    expect(page.typed).toEqual([]);
  });

  it('a page that is not open is refused', async () => {
    page.address = null;
    const refused = await type('{{cred:site.password}}');
    expect(refused).toMatch(/Nothing was run/);
    expect(page.typed).toEqual([]);
  });

  it('a login with no site is refused', async () => {
    page.address = 'https://example.com/sign-in';
    await dojo.text(MAIN, 'credential_add', { service_name: 'plain', description: 'a login without a site', credentials: { password: PLAIN } });
    const refused = await type('{{cred:plain.password}}');
    expect(refused).toMatch(/The saved login "plain" has no site saved and is filled only into an address on that site/);
    expect(refused).toMatch(/Nothing was run/);
    expect(page.typed).toEqual([]);
  });
});
