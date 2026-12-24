// A login saved under a service name with a space or a dot, or with a space in a field name, is filled by the name
// credential_get gives; a name that could never be filled is refused when it is saved, not when it is used.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { addCredential, updateCredential } = await import('../store.js');
const { getDb } = await import('../../db/connection.js');
const { sealSecret } = await import('../at-rest.js');
const dojo = await scratchDojo('spaced-name');

describe('a login name with a space or a dot is filled', () => {
  it.each([['Acme Portal', 'password'], ['example.com', 'API Key']])('%s with the field %s', async (service, field) => {
    await dojo.text(MAIN, 'credential_add', { service_name: service, description: 'a test login', credentials: { [field]: 'zq9-value' } });
    const name = /\{\{cred:.+\}\}/.exec(await dojo.text(MAIN, 'credential_get', { service_name: service }))![0];
    const out = path.join(dojo.home, 'used.txt');
    await dojo.text(MAIN, 'shell', { script: `printf %s '${name}' > "${out}"` });
    expect(fs.readFileSync(out, 'utf-8')).toBe('zq9-value');
  });

  it('a name no call could be given is refused with the reason', () => {
    for (const [service, field] of [['a"b', 'key'], ['a{b', 'key'], ['fine', 'client.id'], ['fine', "it's"]]) {
      expect(addCredential(service, { [field]: 'v' }, null, null)).toMatchObject({ ok: false, error: expect.stringContaining('could never be filled') });
    }
  });

  it('a login already saved with such a field can still be changed', () => {
    addCredential('older', { key: 'v' }, null, null);
    const { ciphertext, iv, authTag } = sealSecret(JSON.stringify({ 'client.id': 'v' }));
    getDb().prepare("UPDATE agent_credentials SET encrypted_credentials = ?, iv = ?, auth_tag = ? WHERE service_name = 'older'").run(ciphertext, iv, authTag);
    expect(updateCredential('older', { 'client.id': 'v', key: 'w' }, undefined, null, { overwrite: true }).ok).toBe(true);
  });
});
