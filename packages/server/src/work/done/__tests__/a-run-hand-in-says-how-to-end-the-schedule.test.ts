// Handing in one run of a repeating reminder says the schedule goes on, and the call it names ends it.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, stateOf, ownerSays, MAIN } from './helpers/decision-world.js';
import { openTurnContext, endTurnContext } from '../../../agent/turn-context.js';

describe('a run hand-in of a repeating reminder', () => {
  it('names the call that ends the schedule on the owner\'s words', async () => {
    freshBoard();
    const made = await call(MAIN, 'work_open', {
      kind: 'reminder', what: 'Take the pill', when: new Date(Date.now() + 3_600_000).toISOString(), repeat_interval: 1, repeat_unit: 'days',
    });
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    const handed = await call(MAIN, 'work_update', {
      action: 'status', status: 'cancelled', task_id: id, note: 'The owner wants no more of these',
      proof: [{ kind: 'remainder', ref: 'the reminder', reason: 'the owner asked for no more' }],
    });
    expect(handed.content).toContain('the schedule goes on');
    expect(handed.content).toContain(`work_validate(action="decide", task_id="${id}", verdict="cancel"`);

    const asked = ownerSays('no more of these');
    openTurnContext(MAIN).root = { kind: 'ask', id: asked, sourceMessageId: asked };
    const ended = await call(MAIN, 'work_validate', { action: 'decide', task_id: id, verdict: 'cancel', reason: 'The owner ended it', user_quote: 'no more of these' });
    endTurnContext(MAIN);
    expect(ended.isError, ended.content).toBe(false);
    expect(stateOf(id)).toBe('abandoned');
  });
});
