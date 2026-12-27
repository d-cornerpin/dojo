import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { freshDojo, list, post, texts, turn, world, MAIN } = await import('./helpers/activity-dojo.js');
beforeEach(freshDojo);

it('keeps a seen question until it is dealt with, and counts what it lists', async () => {
  const { endOwnerTask, openOwnerTask } = await import('../../work/owner-task.js');
  const { id } = openOwnerTask({ agentId: MAIN, question: 'Which day?', taskId: null });
  const asked = await turn({ by: 'nothing', says: 'Which day?' });
  world.db!.prepare('UPDATE work SET root_id = ? WHERE id = ?').run(asked, id);
  const read = await turn({ by: 'nothing', says: 'Read' });
  await turn({ by: 'nothing', says: 'New' });
  await post('seen', { ids: [asked, read] });
  expect(await texts('?filter=open')).toEqual(['New', 'Which day?']);
  expect(await list()).toMatchObject({ total: 3, open: 2 });
  endOwnerTask(id, 'owner', 'user', 'done');
  expect(await texts('?filter=open')).toEqual(['New']);
});
