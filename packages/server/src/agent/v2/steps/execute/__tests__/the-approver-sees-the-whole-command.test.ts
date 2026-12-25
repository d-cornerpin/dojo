// The main agent is asked about the whole of a helper's held command, to its last path.
import { describe, it, expect, vi } from 'vitest';

const asked: string[] = [];
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../approval-decision.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), deliverGateWake: async (e: { payload: string }) => { asked.push(e.payload); return true; },
}));

const { scratchDojo, HELPER } = await import('../../../../tools/__tests__/scratch-dojo.js');
const { dispatch } = await scratchDojo('whole-command');

describe('a held command longer than a line', () => {
  it('is shown to the approver whole', async () => {
    const script = `rm ${Array.from({ length: 40 }, (_, i) => `./build/old-part-${i}.txt`).join(' ')} ./letters/the-last-one.txt`;
    expect((await dispatch(HELPER, 'shell', { script }))?.content).toContain('[HELD by engine');
    expect(asked.join()).toContain(script);
  });
});
