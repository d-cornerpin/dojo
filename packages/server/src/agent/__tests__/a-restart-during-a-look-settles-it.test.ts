// A look whose turn was cut off by a restart never reaches its teardown: the start of the Dojo closes the turn
// and settles the look, so its working rows do not stand in the conversation as words that were said.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { scratchDojo, MAIN } = await import('../tools/__tests__/scratch-dojo.js');
await scratchDojo('look-restart');
const { getDb } = await import('../../db/connection.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { resetWorkingAgentsToIdleAtBoot } = await import('../agent-status.js');

const intentOf = (id: string): string | null =>
  (getDb().prepare('SELECT origin_intent FROM messages WHERE id = ?').get(id) as { origin_intent: string | null }).origin_intent;

describe('the start of the Dojo after a restart in the middle of a look', () => {
  it('takes the look\'s page and unsent notes out of the main view', async () => {
    const page = insertMessage({ agentId: MAIN, role: 'user', content: 'the look page', originIntent: 'look' }).id;
    getDb().prepare(
      `INSERT INTO turns (agent_id, turn_number, subject_kind, subject_id, started_at, answered)
       VALUES (?, 7, 'engine_event', ?, datetime('now'), 0)`,
    ).run(MAIN, page);
    const note = insertMessage({ agentId: MAIN, role: 'assistant', content: 'I should tell the owner', turnNumber: 7 }).id;

    resetWorkingAgentsToIdleAtBoot();

    await vi.waitFor(() => expect(intentOf(note)).toBe('look_work'), { timeout: 10_000 });
    expect(intentOf(page)).toBe('look_work');
  });
});
