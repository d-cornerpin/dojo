// Mark all seen marks what the rule finds up to the message the page had shown; no card, task or delivery moves.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { freshDojo, list, post, turn, world } = await import('./helpers/activity-dojo.js');
beforeEach(freshDojo);

it('leaves later arrivals new and every other record as it was', async () => {
  await turn({ by: 'nothing', says: 'First' });
  const shown = (await list()).items[0].seq;
  await turn({ by: 'nothing', says: 'Arrived meanwhile' });
  const db = world.db!;
  db.exec("INSERT INTO healer_state (scope, key, at_ms, value) VALUES ('owner_told', 'stall:t1', 1, 'A task waits')");
  const others = () => ['healer_state', 'work', 'work_events', 'deliveries', 'turns', 'config'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
  const before = others();
  expect(await post('seen', { through: shown })).toBe(200);
  expect((await list('?filter=open')).items.map((i) => i.text)).toEqual(['Arrived meanwhile']);
  expect(others()).toEqual(before);
});
