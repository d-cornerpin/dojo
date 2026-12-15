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
grants.tools.categories = [...(grants.tools.categories as string[]), 'Agent Credentials (encrypted API keys / tokens the agent uses to call services)'];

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
  it('the main agent is not asked again', async () => {
    await run(MAIN, 'credential_add', { service_name: 'x', description: 'made-up values', credentials: { p: key } });
    const out = await run(MAIN, 'shell', { script: 'cat {{cred:x.p}}' });
    expect(blocked(out)).toBe(false);
  });
});
