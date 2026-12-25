import { expect, it } from 'vitest';
import { restoreSlots } from '../lib/shortcuts';

const ids = ['vault', 'techniques', 'settings', 'agents'];

it('drops unknowns, duplicates, extra data and corrupt ranks', () => {
  const saved = JSON.stringify([
    { id: 'agents', seen: 42, name: 'private' }, { id: 'agents', seen: 4 },
    { id: 'test', seen: 1 }, { id: 'vault', seen: -1 }, null,
  ]);
  expect(restoreSlots(saved, ids)).toEqual([{ id: 'agents', seen: 1 }]);
  expect(restoreSlots('bad', ids)).toEqual([]);
});
