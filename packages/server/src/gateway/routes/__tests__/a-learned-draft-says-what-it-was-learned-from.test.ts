// The page of a learned technique gets the work its batch held; a batch with no list kept gives none, and a technique
// nobody learned says nothing of it.
import { it, expect, vi } from 'vitest';

vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));

const { scratchDojo } = await import('../../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('learned-from');
const { getDb } = await import('../../../db/connection.js');
const { createTechnique } = await import('../../../techniques/store.js');
const { techniquesRouter } = await import('../techniques.js');

const learnedItems = async (name: string, learnedFrom: string | null) => {
  const { id } = createTechnique({ name, displayName: name, description: 'A procedure', instructions: '# Compare', tags: [], learnedFrom });
  return (await (await techniquesRouter.request(`/${id}`)).json() as { data: { learnedItems?: unknown } }).data.learnedItems;
};

it('names the work behind a learned technique', async () => {
  const items = [{ kind: 'lesson', taskId: 't1', text: 'Use the delivery date' }];
  getDb().prepare('INSERT INTO technique_learning_batches (thread_id, items, created_at) VALUES (?, ?, ?)').run('batch-1', JSON.stringify(items), Date.now());
  expect(await learnedItems('learned', 'batch-1')).toEqual(items);
  expect(await learnedItems('unlisted', 'batch-2')).toEqual([]);
  expect(await learnedItems('typed', null)).toBeUndefined();
});
