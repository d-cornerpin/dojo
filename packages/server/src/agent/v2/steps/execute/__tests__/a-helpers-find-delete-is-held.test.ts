// A helper's line that runs find with -delete is held like rm; a find that only lists is not.
// Driven through the turn loop's dispatch step; nothing runs.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../approval-decision.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), deliverGateWake: async () => true }));

const { scratchDojo, HELPER } = await import('../../../../tools/__tests__/scratch-dojo.js');
const { dispatch } = await scratchDojo('find-delete');

describe('a helper\'s find -delete is held', () => {
  it.each(['find . -name "*.tmp" -delete', 'find ./build -type f -delete', 'ls | xargs find -delete'])('%s is held', async (script) => {
    expect((await dispatch(HELPER, 'shell', { script }))?.content).toContain('[HELD by engine');
  });

  it.each(['find . -name "*.tmp"', 'grep -- -delete notes.txt'])('%s is not held', async (script) => {
    expect(await dispatch(HELPER, 'shell', { script })).toBeNull();
  });
});
