// Three send-backs take a hand-in from the project manager; an approval starts the count again.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { whoDecides } from '../who-decides.js';
import { appendWorkEvent } from '../../store.js';
import { freshBoard, PM, MAIN, TASK } from './helpers/decision-world.js';

const decided = (verdict: 'send_back' | 'approve'): void => { appendWorkEvent(TASK, 'decided', PM, { verdict, reason: 'the totals' }); };

describe('send-backs count since the newest approval', () => {
  it('keeps the project manager after an approval, and escalates again on three more', () => {
    freshBoard();
    for (const v of ['send_back', 'send_back', 'send_back'] as const) decided(v);
    expect(whoDecides(TASK)).toEqual({ kind: 'agent', agentId: MAIN });
    decided('approve');
    expect(whoDecides(TASK)).toEqual({ kind: 'agent', agentId: PM });
    for (const v of ['send_back', 'send_back', 'send_back'] as const) decided(v);
    expect(whoDecides(TASK)).toEqual({ kind: 'agent', agentId: MAIN });
  });
});
