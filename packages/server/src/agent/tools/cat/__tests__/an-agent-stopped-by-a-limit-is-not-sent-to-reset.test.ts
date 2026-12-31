// An agent stopped by the spending limit is shown with that cause: no reset is advised for it, in the list or when a
// message to it is refused. An agent stopped by an error loop still is.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../../db/connection.js', async () => (await import('../../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { doneDb } from '../../../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, call, MAIN, WORKER, OTHER } from '../../../../work/done/__tests__/helpers/decision-world.js';

const CAUSE = "Today's spending limit is reached, so this agent's turn was not run.";
const pause = (lastError: string): void => {
  doneDb().prepare("UPDATE agents SET status = 'paused', last_error = ? WHERE id = ?").run(lastError, WORKER);
};

beforeEach(() => freshBoard());

describe('an agent stopped by a limit is not sent to reset', () => {
  it('both lists give the cause and advise no reset', async () => {
    pause(`[budget_stop] ${CAUSE}`);
    for (const verbose of [false, true]) {
      const { content } = await call(MAIN, 'list_agents', { verbose });
      expect(content).toContain(`PAUSED (the owner was told: "${CAUSE}")`);
      expect(content).not.toMatch(/reset_session|budget_stop/);
    }
  });

  it('a refused message gives the cause and advises no reset', async () => {
    pause(`[budget_stop] ${CAUSE}`);
    const r = await call(OTHER, 'send_to_agent', { agent: WORKER, intent: 'QUESTION', payload: 'Is the report ready?' });
    expect(r.isError).toBe(true);
    expect(r.content).toContain(CAUSE);
    expect(r.content).not.toContain('reset_session');
  });

  it('an agent paused by an error loop is still to be reset, or started again by a message', async () => {
    pause('the same call failed five times');
    doneDb().prepare("INSERT INTO error_loop_state (agent_id, kind, at_ms) VALUES (?, 'paused', 1)").run(WORKER);
    expect((await call(MAIN, 'list_agents', {})).content).toContain('1 agent(s) injured/paused. Use reset_session');
    expect((await call(MAIN, 'list_agents', { verbose: true })).content).toContain('a message from the main agent starts it again');
  });
});
