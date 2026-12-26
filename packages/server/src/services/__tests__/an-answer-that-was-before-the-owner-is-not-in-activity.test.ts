// An answer the owner had before him as it came was plain conversation; one he missed is in Activity, and stays there
// once opened. What an agent brought unasked is new until he opens it, unless it came in before his eyes.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { HELPER, freshDojo, list, post, texts, turn, world } = await import('./helpers/activity-dojo.js');
beforeEach(freshDojo);

const answer = (says: string) => turn({ agent: HELPER, by: 'owner', says });

it('an answer that came in before him leaves; one he opened stays, seen', async () => {
  const [watched, missed] = [await answer('Watched'), await answer('Missed')];
  await post('seen', { onScreen: [watched], live: true });
  await post('seen', { ids: [missed] });
  await post('seen', { onScreen: [missed], live: true });
  expect((await list()).items.map((i) => [i.text, i.seen])).toEqual([['Missed', true]]);
  expect(world.frames).toEqual(['activity:changed', 'activity:changed']);
});

it('coming back to a chat counts only for its newest message', async () => {
  const [older, newest] = [await answer('Older'), await answer('Newest')];
  await post('seen', { onScreen: [older, newest], live: false });
  expect(await texts()).toEqual(['Older']);
});

it('coming back to a chat never marks what the agent brought unasked', async () => {
  const brought = await turn({ by: 'nothing', says: 'A document' });
  await post('seen', { onScreen: [brought], live: false });
  expect((await list()).unread).toBe(1);
  await post('seen', { onScreen: [brought], live: true });
  expect(await list()).toMatchObject({ unread: 0, total: 1 });
});
