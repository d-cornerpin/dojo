// The destructive hold's look at a helper's call reads the saved login it names without counting a use; the call
// that runs counts once.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN, HELPER } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const dojo = await scratchDojo('held-look');
const { holdKindFor } = await import('../../agent/destructive-gate.js');
const { fillCredentialNames } = await import('../secret-fields.js');
const { getDb } = await import('../../db/connection.js');

const uses = () => (getDb().prepare(`SELECT access_count FROM agent_credentials WHERE service_name = 'site'`).get() as { access_count: number }).access_count;

describe("a held call's look does not count as a use", () => {
  it('the hold reads the login without counting; filling it for the run counts once', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'site', description: 'a test login', credentials: { pw: 'v-1' } });
    const call = { script: `rm -rf "{{cred:site.pw}}"` };
    const before = uses();
    await holdKindFor(HELPER, 'shell', call);
    expect(uses()).toBe(before);
    fillCredentialNames(HELPER, 'shell', call).release();
    expect(uses()).toBe(before + 1);
  });
});
