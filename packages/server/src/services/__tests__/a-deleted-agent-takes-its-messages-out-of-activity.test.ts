// An ended agent's messages stay, marked so; a permanently deleted agent's go with it.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { HELPER, freshDojo, list, turn, world } = await import('./helpers/activity-dojo.js');
const { purgeAgentRows } = await import('../../agent/purge.js');
beforeEach(freshDojo);

it('keeps an ended one and drops a deleted one', async () => {
  await turn({ agent: HELPER, by: 'scheduler', says: 'The itinerary' });
  world.db!.prepare("UPDATE agents SET status = 'terminated' WHERE id = ?").run(HELPER);
  expect((await list()).items).toMatchObject([{ agentName: 'Travel Desk', agentEnded: true }]);
  purgeAgentRows(HELPER);
  expect(await list()).toMatchObject({ items: [], total: 0, unread: 0 });
});
