// What the main agent wrote the owner while it worked on a board event is not in Activity, but it stays on the agent's
// own record of what it told the owner, so it does not tell it a second time.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { MAIN, freshDojo, texts, turn, world } = await import('./helpers/activity-dojo.js');
const { raisedLines } = await import('../raise/raises.js');
beforeEach(freshDojo);

it('is left out of the one and kept in the other', async () => {
  const id = await turn({ by: 'tracker', says: 'The plumber cancelled.' });
  world.db!.prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, message_id)
    VALUES ('d1', ?, 1, 'dashboard', 'dashboard', 'owner', 'delivered', ?)`).run(MAIN, id);
  expect(await texts()).toEqual([]);
  expect(raisedLines(MAIN, 0, 10).join()).toContain('The plumber cancelled.');
});
