// An agent passing on an approval in the owner's words needs the decision model to read them as a clear yes. A no, an
// unsure answer or no model leaves the card; a send-back asks nothing.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { installJudgment } from '../../../agent/decision-hooks.js';
import { freshBoard, handedIn, stateOf, ownerSays, ownerAsked, relayAnswering } from './helpers/decision-world.js';

async function answered(words: string, said: boolean | null, verdict = 'approve') {
  freshBoard();
  await handedIn();
  ownerAsked();
  installJudgment(async () => (said === null ? null : { approves: said }));
  return relayAnswering(ownerSays(words), words, verdict);
}

describe('a no from the owner is never an approval', () => {
  for (const [why, words, said, told] of [
    ['reads them as a no', 'No.', false, /not be read as a clear yes/],
    ['gives no answer', 'Yes.', null, /could not be checked just now.*tap the card\./],
  ] as const) {
    it(`the model ${why}: nothing is approved and the card stays`, async () => {
      const r = await answered(words, said);
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(told);
      expect(stateOf()).toBe('handed_in');
    });
  }

  it('a clear yes is applied', async () => {
    expect((await answered('Yes, the report is fine.', true)).isError).toBe(false);
    expect(stateOf()).toBe('done');
  });

  it('a send-back needs no such reading', async () => {
    expect((await answered('No, redo the totals.', null, 'send_back')).isError).toBe(false);
    expect(stateOf()).toBe('sent_back');
  });
});
