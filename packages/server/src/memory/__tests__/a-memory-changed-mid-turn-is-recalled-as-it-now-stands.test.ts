// The recall search is kept for the steps of one turn; a memory corrected or removed between two steps is put in
// front of the model as the vault holds it now.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('recall-changed');
const { getDb } = await import('../../db/connection.js');
const { insertMessage } = await import('../message-store.js');
const { createEntry, updateEntry, deleteEntry } = await import('../../vault/store.js');
const { buildRecallLaneMessage } = await import('../recall-lane.js');

const recalled = async (): Promise<string> => (await buildRecallLaneMessage(MAIN, true, null)).recall ?? '';

describe('a memory changed between two steps of a turn', () => {
  it('is served with its new words, and not at all once deleted', async () => {
    insertMessage({ agentId: MAIN, role: 'user', content: 'Recycling goes out on Monday.' });
    const { id } = await createEntry({ agentId: MAIN, content: 'Recycling goes out on Monday.', type: 'fact' });
    // The vector is written after the call returns; the search below is kept, so it must see it.
    await vi.waitFor(() => expect(getDb().prepare('SELECT embedding FROM vault_entries WHERE id = ?').pluck().get(id)).not.toBeNull());
    expect(await recalled()).toContain('on Monday');

    updateEntry(id, { content: 'Recycling goes out on Thursday.' });
    const corrected = await recalled();
    expect(corrected).toContain('on Thursday');
    expect(corrected).not.toContain('on Monday');

    deleteEntry(id);
    expect(await recalled()).not.toContain('Recycling goes out');
  });
});
