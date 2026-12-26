// The time of a reply is the first message the owner linked to this one; a message linked to nothing, or to another, is not it.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { MAIN, freshDojo, list, turn, world } = await import('./helpers/activity-dojo.js');
const { insertMessage } = await import('../../memory/message-store.js');
beforeEach(freshDojo);

it('takes the first linked one', async () => {
  const [other, asked] = [await turn({ by: 'nothing', says: 'Other' }), await turn({ by: 'nothing', says: 'Which one?' })];
  const reply = (id: string | null, at: number) => world.db!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, insertMessage({
    agentId: MAIN, role: 'user', content: 'Yes', channel: 'dashboard', senderId: 'owner',
    inboundMeta: JSON.stringify({ channel: 'dashboard', authorized: true, relation: 'owner', replyTo: id && { id } }) }).id);
  reply(null, 1000); reply(asked, 3000); reply(asked, 5000);
  expect((await list()).items.map((i) => [i.id, i.repliedAt])).toEqual([[asked, 3000], [other, null]]);
});
