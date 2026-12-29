// A click type the mouse program has no verb for is named as an error; it is never made as a left click and reported as done.
import { expect, it, vi } from 'vitest';

const ran = vi.hoisted(() => [] as string[][]);
vi.mock('../stop-bound-run.js', () => ({
  programOnPath: () => true,
  runBoundToTheStop: async (_program: string, argv: string[]) => { ran.push(argv); return ''; },
}));

import { mouseClick } from '../system-control.js';

it('an unknown kind of click makes no click', async () => {
  expect(await mouseClick('agent-a', { x: 1, y: 2, click_type: 'middle' })).toMatch(/^Error: .*left, right or double/);
  expect(ran).toEqual([]);
  expect(await mouseClick('agent-a', { x: 1, y: 2 })).toBe('Clicked left at (1, 2)');
  expect(ran).toEqual([['c:1,2']]);
});
