// A helper's saved notes pass to the agent that made it when the helper ends, whether it finishes its job or its
// maker ends it, so they are not left under an id no one reads. Driven through completeAgent and terminateAgent.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('../../work/done/__tests__/helpers/ladder-world.js')).wsMock());
vi.mock('../browser.js', () => ({ closeSession: async () => {} }));
vi.mock('../../vault/archive.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), archiveAgentConversation: () => null }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { completeAgent, terminateAgent } from '../spawner.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, MAIN as MAKER, WORKER as HELPER } from '../../work/done/__tests__/helpers/decision-world.js';
import { resetLadderWorld } from '../../work/done/__tests__/helpers/ladder-world.js';

function seed(): void {
  const db = doneDb();
  db.prepare("UPDATE agents SET status = 'working', parent_agent = ?, classification = 'apprentice' WHERE id = ?").run(MAKER, HELPER);
  db.prepare("INSERT INTO vault_entries (id, agent_id, agent_name, type, content) VALUES ('note-1', ?, 'helper', 'fact', 'The family dog is called Biscuit.')").run(HELPER);
}
const owner = (): string => (doneDb().prepare("SELECT agent_id FROM vault_entries WHERE id = 'note-1'").get() as { agent_id: string }).agent_id;

beforeEach(() => { freshBoard(); resetLadderWorld(); });

describe("a helper's saved notes reach its maker when it ends", () => {
  it('a helper that finishes its job hands its notes to its maker', async () => {
    seed();
    await completeAgent(HELPER, 'complete', 'Done.');
    expect(owner()).toBe(MAKER);
  });

  it('a helper its maker ends hands its notes over too', () => {
    seed();
    terminateAgent(HELPER, 'no longer needed');
    expect(owner()).toBe(MAKER);
  });

  it('a hidden note keeps its old last-changed time when it changes hands', () => {
    seed();
    doneDb().prepare("UPDATE vault_entries SET is_obsolete = 1, updated_at = '2026-01-01 00:00:00' WHERE id = 'note-1'").run();
    terminateAgent(HELPER, 'no longer needed');
    const row = doneDb().prepare("SELECT agent_id, updated_at FROM vault_entries WHERE id = 'note-1'").get() as { agent_id: string; updated_at: string };
    expect(row).toEqual({ agent_id: MAKER, updated_at: '2026-01-01 00:00:00' });
  });
});
