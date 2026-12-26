// The welcome offers the three newest new messages above what it last covered; covering them marks nothing seen, and the
// mark never goes back.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { freshDojo, post, summary, turn } = await import('./helpers/activity-dojo.js');
beforeEach(freshDojo);

it('greets once', async () => {
  for (const says of ['1', '2', '3', '4']) await turn({ by: 'nothing', says });
  const first = await summary();
  expect(first).toMatchObject({ unread: 4, through: first.welcome[0].seq });
  expect(first.welcome.map((i) => i.text)).toEqual(['4', '3', '2']);
  await post('greeted', { through: first.through! });
  await post('greeted', { through: 1 });
  expect(await summary()).toEqual({ unread: 4, welcome: [], through: null });
  await post('greeted', { through: 9_999_999 });
  await turn({ by: 'nothing', says: '5' });
  expect((await summary()).welcome.map((i) => i.text)).toEqual(['5']);
});
