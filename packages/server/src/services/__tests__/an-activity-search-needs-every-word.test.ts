// Search looks in the message, the agent's name and the file names; every word must match, and engine text never does.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { HELPER, freshDojo, texts, turn } = await import('./helpers/activity-dojo.js');
beforeEach(freshDojo);

it.each([
  ['morning TRAIN', ['The morning train is cheaper']],
  ['travel train', ['The morning train is cheaper']],
  ['itinerary', ['Finished']],
  ['train itinerary', []],
  ['due', []],
])('"%s"', async (q, found) => {
  await turn({ agent: HELPER, by: 'scheduler', says: 'The morning train is cheaper' });
  await turn({ by: 'scheduler', says: 'Finished', files: [{ fileId: 'f1', filename: 'Itinerary.docx', path: '/gone/Itinerary.docx' }] });
  expect(await texts(`?q=${encodeURIComponent(q)}`)).toEqual(found);
});
