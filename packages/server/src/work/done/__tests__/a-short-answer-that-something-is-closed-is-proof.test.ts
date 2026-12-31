// "It is closed." can be the whole true answer to a question, so a delivery of it is proof. A bare claim
// that the work is done, or that the task is closed, still is not.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { handIn } from '../hand-in.js';
import { freshBoard, deliveredToOwner, WORKER, TASK } from './helpers/decision-world.js';

const handInWith = (text: string) => {
  freshBoard();
  return handIn({ workId: TASK, by: { kind: 'worker', agentId: WORKER }, outcome: 'finished',
    items: [{ kind: 'delivery', ref: deliveredToOwner(WORKER, text) }], note: 'Answered the owner' });
};

describe('a short true answer is not a status claim', () => {
  it.each(['It is closed.', 'It’s already closed today.'])('hands in on %s', (text) => {
    expect(handInWith(text).kind).toBe('handed_in');
  });

  it.each(['Done.', 'It is done.', 'Closed.', 'The task is closed.', 'It is closed, please review.'])('refuses %s', (text) => {
    const r = handInWith(text);
    expect(r.kind).toBe('refused');
    expect(r.text).toMatch(/only a status claim/);
  });
});
