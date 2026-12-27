// The list pages by the order of the messages with no upper bound, and a page is full however many were left out.
// What waits on the owner comes whole.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { freshDojo, list, turn, world, MAIN } = await import('./helpers/activity-dojo.js');
beforeEach(freshDojo);

it('gives every message once, thirty at a time', async () => {
  for (let i = 1; i <= 215; i++) { await turn({ by: 'nothing', says: `n${i}` }); if (i % 5 === 0) await turn({ by: 'contact', channel: 'sms', says: 'For a contact' }); }
  const pages: string[][] = [];
  for (let before: number | null = null, first = true; first || before; first = false) {
    const page = await list(before ? `?before=${before}` : '');
    expect(page).toMatchObject({ total: 215, unread: 215 });
    pages.push(page.items.map((i) => i.text));
    before = page.next;
  }
  expect(pages.map((p) => p.length)).toEqual([30, 30, 30, 30, 30, 30, 30, 5]);
  expect(pages.flat()).toEqual(Array.from({ length: 215 }, (_, i) => `n${215 - i}`));
});

it('gives every question that waits on the owner at once', async () => {
  const { openOwnerTask } = await import('../../work/owner-task.js');
  for (let i = 1; i <= 35; i++) {
    const { id } = openOwnerTask({ agentId: MAIN, question: `Question ${i}?`, taskId: null });
    world.db!.prepare('UPDATE work SET root_id = ? WHERE id = ?').run(await turn({ by: 'nothing', says: `Question ${i}?` }), id);
  }
  const page = await list('?filter=yours');
  expect(page.next).toBeNull();
  expect(page.items.flatMap((i) => i.asks!.questions)).toEqual(Array.from({ length: 35 }, (_, i) => `Question ${35 - i}?`));
});
