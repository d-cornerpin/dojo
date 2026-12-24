// A message $search stops at 1,000 results, so a measure that reads that many has not counted them all.

import { describe, it, expect, vi } from 'vitest';

const found = vi.hoisted(() => ({ n: 0 }));
vi.mock('../graph-pages.js', () => ({ readAllPages: async () => ({ ok: true, value: Array.from({ length: found.n }, (_, i) => ({ id: String(i) })) }) }));
vi.mock('../accounts.js', () => ({ resolveMicrosoftAccountForRead: () => ({ account: { id: 'a' } }) }));

import { countOutlookSearch } from '../measure-count.js';

describe('an Outlook search count', () => {
  it('is given below the ceiling and refused at it', async () => {
    found.n = 999;
    expect(await countOutlookSearch({ query: 'invoice' }, 'a1', 'Agent One', 'agent')).toEqual({ ok: true, count: 999 });
    found.n = 1000;
    expect(await countOutlookSearch({ query: 'invoice' }, 'a1', 'Agent One', 'agent')).toMatchObject({ ok: false });
  });
});
