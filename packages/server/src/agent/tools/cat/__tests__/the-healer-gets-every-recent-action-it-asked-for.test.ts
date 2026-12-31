// healer_recent_actions returns every row asked for, 50 of them included, and each stays one short line.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, HEALER } from '../../__tests__/scratch-dojo.js';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { text } = await scratchDojo('healer-recent');
const { getDb } = await import('../../../../db/connection.js');

describe('the Healer asks for its recent actions', () => {
  it('all 50 arrive, the oldest included', async () => {
    const add = getDb().prepare(`INSERT INTO healer_actions (id, category, description, action_taken, result, agent_id, created_at)
      VALUES (?, 'AGENT_PAUSED', 'd', 'a', 'success', ?, datetime('now', ?))`);
    const ids = Array.from({ length: 50 }, (_, i) => `act${String(i).padStart(5, '0')}`);
    ids.forEach((id, i) => add.run(id, HEALER, `-${i} minutes`));
    const answer = await text(HEALER, 'healer_recent_actions', { limit: 50 });
    for (const id of ids) expect(answer).toContain(id);
    expect(answer).not.toContain('[truncated]');
  });

  it('a long outcome written into the log does not make its line long', async () => {
    await text(HEALER, 'healer_log_action', { category: 'AGENT_ERROR', description: 'd', result: 'failed because '.repeat(2000) });
    const answer = await text(HEALER, 'healer_recent_actions', { limit: 50 });
    expect(Math.max(...answer.split('\n').map((l) => l.length))).toBeLessThan(100);
  });
});
