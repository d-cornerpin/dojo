// A model that moves a saved login to another site often fills the optional `credentials` too, with an empty object,
// with the site alone or with blank fields. None of them is a new login: every stored field is kept.
import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const dojo = await scratchDojo('cred-empty-login');
const { getCredentialByService } = await import('../store.js');
const saved = (): unknown => getCredentialByService('shop', MAIN)?.credentials;

describe('an empty login never erases a saved one', () => {
  it.each([
    [{ site: 'two.example.com', credentials: {} }, 'two.example.com'],
    [{ credentials: { site: 'three.example.com' } }, 'three.example.com'],
    [{ credentials: {} }, 'one.example.com'],
    [{ site: 'two.example.com', credentials: { user: null, password: ' ' } }, 'two.example.com'],
  ])('credential_update with %j', async (args, site) => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'shop', credentials: { user: 'u', password: 'p-1', site: 'one.example.com' }, overwrite: true });
    await dojo.text(MAIN, 'credential_update', { service_name: 'shop', overwrite: true, ...args });
    expect(saved()).toEqual({ user: 'u', password: 'p-1', site });
  });

  it('credential_add over it is refused', async () => {
    const before = saved();
    expect(await dojo.text(MAIN, 'credential_add', { service_name: 'shop', credentials: {}, overwrite: true })).toMatch(/must be an object with the login's fields/);
    expect(saved()).toEqual(before);
  });
});
