// A site-only `credential_update` whose site already equals the saved site would write nothing, so it must
// reach the store's no-op receipt instead of the refusal that tells the agent it is moving the login.
// Moving the login to a different saved site still takes overwrite.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../router/selector.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  selectModel: () => ({ modelId: 'light-test' }),
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'ok' }),
}));

const dojo = await scratchDojo('cred-own-site');
const VALUE = 'zq9-own-site-value-42';

describe('a login given its own site again changes nothing', () => {
  it('the saved site passed back without overwrite answers with the nothing-was-written receipt', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'ownsite', description: 'a login on one site', credentials: { key: VALUE, site: 'example.com' } });
    const receipt = await dojo.text(MAIN, 'credential_update', { service_name: 'ownsite', site: 'example.com' });
    expect(receipt).toContain('already holds exactly these values: nothing was written');
    expect(receipt).not.toContain('Error:');
    expect(receipt).not.toContain('moving this login to another site');
    expect(receipt).not.toContain(VALUE);
  });

  it('a following move to another site without overwrite is still refused with the site-move text', async () => {
    const refused = await dojo.text(MAIN, 'credential_update', { service_name: 'ownsite', site: 'other.example.org' });
    expect(refused).toContain('Error:');
    expect(refused).toContain('If you are moving this login to another site');
    expect(refused).toContain('overwrite=true');
  });
});
