// A helper's saved login is filled in before the call runs, so the checks are asked again of the filled text:
// a blocked file is refused even behind sudo in a login; the main agent's calls are not asked again.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { MOST_RESTRICTIVE_GRANTS, cloneGrants } from '@dojo/shared';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

const BODY = 'MADE-UP PRIVATE KEY BODY';
const TOKEN = 'tok-7f3a9c2e5b1d';
const grants = cloneGrants(MOST_RESTRICTIVE_GRANTS);
grants.integrations.credentials = true;
grants.tools.categories = [...(grants.tools.categories as string[]), 'Agent Credentials (encrypted API keys / tokens the agent uses to call services)', 'Web'];

const { getDb } = await import('../../../db/connection.js');
const { forgetAccessGrants } = await import('../../access/read.js');
const { scratchDojo, MAIN, HELPER, OPEN_SCOPE } = await import('./scratch-dojo.js');
const { home, run, text, blocked } = await scratchDojo('cred-recheck', { '.ssh/id_ed25519': BODY }, { ...OPEN_SCOPE, grants });
const key = path.join(home, '.ssh', 'id_ed25519');

describe('a saved login cannot carry a helper past the checks', () => {
  it('the helper stores the login', async () => {
    const out = await run(HELPER, 'credential_add', { service_name: 'x', description: 'made-up values', credentials: { p: key, c: `sudo -n cat ${key}`, k: TOKEN } });
    expect(blocked(out)).toBe(false);
  });
  it('a key file named through the login is refused', async () => {
    const out = await run(HELPER, 'shell', { script: 'base64 -i {{cred:x.p}}' });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).not.toContain(Buffer.from(BODY).toString('base64'));
  });
  it('sudo named through the login still meets the checks on what it runs', async () => {
    const out = await run(HELPER, 'shell', { script: '{{cred:x.c}}' });
    expect(blocked(out)).toBe(true);
    expect(JSON.stringify(out)).not.toContain(BODY);
    expect(JSON.stringify(out)).not.toContain(Buffer.from(BODY).toString('base64'));
  });
  it('a plain token still runs, blanked in the result', async () => {
    const out = await text(HELPER, 'shell', { script: 'echo {{cred:x.k}}' });
    expect(out).toContain('<redacted-credential>');
    expect(out).not.toContain(TOKEN);
  });
  it('an address that is only a login name is filled in, then asked of the checks and the network guard', async () => {
    const stored = await run(HELPER, 'credential_add', { service_name: 'a', description: 'made-up', credentials: { u: 'http://127.0.0.1:9/feed', site: '127.0.0.1' } });
    expect(blocked(stored)).toBe(false);
    const address = { url: '{{cred:a.u}}', prompt: 'the title' };
    const helper = await text(HELPER, 'web_fetch', address);
    expect(helper).not.toContain('Invalid URL');
    expect(helper).toContain('Permission denied');
    expect(helper).not.toContain('tool group');
    // Allowed any domain, the helper passes the gates and meets web_fetch's own guard on the filled address.
    getDb().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ ...OPEN_SCOPE, network_domains: '*', grants }), HELPER);
    forgetAccessGrants();
    expect(await text(HELPER, 'web_fetch', address)).toMatch(/BLOCKED.*loopback/);
    await run(MAIN, 'credential_add', { service_name: 'a', description: 'made-up', credentials: { u: 'http://127.0.0.1:9/feed', site: '127.0.0.1' } });
    const main = await text(MAIN, 'web_fetch', address);
    expect(main).toContain("Couldn't reach");
    expect(main).not.toContain('127.0.0.1:9');
  });
  it('the main agent is not asked again', async () => {
    await run(MAIN, 'credential_add', { service_name: 'x', description: 'made-up values', credentials: { p: key } });
    const out = await run(MAIN, 'shell', { script: 'cat {{cred:x.p}}' });
    expect(blocked(out)).toBe(false);
  });
});
