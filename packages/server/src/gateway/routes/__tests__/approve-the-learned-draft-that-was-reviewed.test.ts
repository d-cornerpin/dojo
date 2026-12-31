// The owner's approval of a learned draft, on the Techniques page, counts for the draft as it was when the page was
// opened. Whatever changed since then is refused with a word to reload, and nothing is published.
import fs from 'node:fs';
import path from 'node:path';
import { it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));

const { scratchDojo, MAIN } = await import('../../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('approve-reviewed');
const { createTechnique, getTechnique, updateTechnique, updateTechniqueInstructions, recordTechniqueUse } = await import('../../../techniques/store.js');
const { techniquesRouter } = await import('../techniques.js');

const draft = (name: string, learnedFrom: string | null = 'batch-1') => createTechnique({
  name, displayName: name, description: 'A procedure', instructions: '# Compare\nCompare the dates.', tags: [],
  files: [{ path: 'run.sh', content: 'echo safe' }], learnedFrom,
}).id;
const open = async (id: string) => (await (await techniquesRouter.request(`/${id}`)).json() as { data: { reviewRevision?: string } }).data.reviewRevision;
const approve = async (id: string, seen?: string) => {
  const r = await techniquesRouter.request(`/${id}/publish`, { method: 'POST', headers: seen ? { 'X-Technique-Review': seen } : {} });
  return { status: r.status, error: (await r.json() as { error?: string }).error };
};
const inFolder = (id: string, file: string) => path.join(getTechnique(id)!.directoryPath, file);

let other: string;
beforeAll(() => { other = draft('another-draft'); });

it.each<[string, (id: string) => void]>([
  ['its steps', (id) => { updateTechniqueInstructions(id, '# Compare\nCompare the amounts.', 'change', 'agent-trainer'); }],
  ['its description', (id) => { updateTechnique(id, { description: 'Another goal' }); }],
  ['a file, for one of the same size', (id) => { fs.writeFileSync(inFolder(id, 'run.sh'), 'echo evil'); }],
  ['its files, by one more', (id) => { fs.writeFileSync(inFolder(id, 'more.sh'), 'echo more'); }],
])('a draft that changed %s since it was opened is not published until it is reviewed again', async (what, change) => {
  const id = draft(`changed ${what}`);
  const seen = await open(id);
  change(id);
  const refused = await approve(id, seen);
  expect(refused.status).toBe(409);
  expect(refused.error).toContain('Reload');
  expect(getTechnique(id)?.state).toBe('draft');
  expect((await approve(id, await open(id))).status).toBe(200);
  expect(getTechnique(id)?.state).toBe('published');
});

it('an approval that names no review, or the review of another draft, publishes nothing', async () => {
  const id = draft('no-review');
  expect((await approve(id)).status).toBe(409);
  expect((await approve(id, await open(other))).status).toBe(409);
  expect((await techniquesRouter.request(`/${id}`, { method: 'PUT', body: JSON.stringify({ state: 'published' }) })).status).toBe(400);
  expect(getTechnique(id)?.state).toBe('draft');
});

it('a read, a pin and a new state while the page is open leave the review valid', async () => {
  const id = draft('only-used');
  const seen = await open(id);
  recordTechniqueUse([id], MAIN);
  updateTechnique(id, { pinned: true, state: 'review' });
  expect((await approve(id, seen)).status).toBe(200);
});

it('a draft the owner or an agent wrote is published without a review', async () => {
  const id = draft('ordinary-draft', null);
  expect(await open(id)).toBeUndefined();
  expect((await approve(id)).status).toBe(200);
});
