import { expect, it } from 'vitest';
import { visitSlot, restoreSlots } from '../lib/shortcuts';

const ids = ['vault', 'techniques', 'settings', 'agents'];

it('refreshes slots in place and replaces only the oldest', () => {
  const slots = ['vault', 'techniques', 'settings', 'vault', 'agents', 'trace', 'reset']
    .reduce<ReturnType<typeof restoreSlots>>((prev, id) => visitSlot(prev, id, ids), []);
  expect(slots.map(s => s.id)).toEqual(['vault', 'agents', 'settings']);
  expect(slots.map(s => s.seen)).toEqual([2, 3, 1]);
});
