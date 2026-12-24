// A vault_update the vault turns down is a failed call, whatever word its refusal starts with.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { scratchDojo, MAIN } from './scratch-dojo.js';
import { createEntry } from '../../../vault/store.js';
import { toolResultOf } from '../index.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const dojo = await scratchDojo('refused-vault-update');

let id = '';
beforeAll(async () => { id = (await createEntry({ agentId: MAIN, content: 'Tea, no sugar.', type: 'fact' })).id; });

describe('a refused memory correction', () => {
  it('is reported as an error', async () => {
    const result = await dojo.run(MAIN, 'vault_update', { entry_id: id, new_content: 'x'.repeat(5000), reason: 'longer' });
    expect(toolResultOf(result)).toMatchObject({ isError: true, content: expect.stringContaining('Too long for a [fact] vault entry') });
  });
});
