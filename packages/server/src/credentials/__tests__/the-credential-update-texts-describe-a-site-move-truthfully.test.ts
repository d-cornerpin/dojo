// A saved login fills only into the site it was saved for. `credential_update` can move that site without
// the agent ever seeing the value, so the texts a model reads about a site move must say the value stays.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';
import { credentialsToolDefinitions } from '../tools.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../router/selector.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  selectModel: () => ({ modelId: 'light-test' }),
}));
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: 'ok' }),
}));

const dojo = await scratchDojo('cred-site-texts');
const VALUE = 'zq9-site-move-value-42';

describe('the credential_update texts describe a site move truthfully', () => {
  it('moving a saved site without overwrite names the call that keeps the value', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'moved', description: 'a login on one site', credentials: { key: VALUE, site: 'first.example.org' } });
    const refused = await dojo.text(MAIN, 'credential_update', { service_name: 'moved', site: 'second.example.org' });
    expect(refused).toMatch(/A credential is already stored under "moved"/);
    expect(refused).toContain('credential_update(service_name="moved", site=');
    expect(refused).toMatch(/the stored value stays/);
    expect(refused).not.toMatch(/destroy/i);
    expect(refused).not.toContain('credentials=');
  });

  it('updating credentials without overwrite still says replacing destroys the stored value', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'replaced', description: 'a saved login', credentials: { key: VALUE } });
    const refused = await dojo.text(MAIN, 'credential_update', { service_name: 'replaced', credentials: { key: 'another-value-77' } });
    expect(refused).toContain('Error:');
    expect(refused).toMatch(/destroys the stored value/i);
  });

  it('the credential_add refusal on a taken name never mentions a site', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'taken', description: 'first', credentials: { key: VALUE } });
    const refused = await dojo.text(MAIN, 'credential_add', { service_name: 'taken', credentials: { key: 'other' } });
    expect(refused).toContain('Error:');
    expect(refused).not.toContain('site=');
  });

  it('the credential_update overwrite text says it covers moving a saved site', () => {
    const update = credentialsToolDefinitions.find((t) => t.name === 'credential_update');
    expect(update, 'the tool is offered').toBeDefined();
    expect(update?.input_schema.properties?.overwrite?.description, 'a site move needs the flag')
      .toMatch(/move a site already saved/i);
  });
});
