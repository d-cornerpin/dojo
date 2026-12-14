// After a batch of saved conversations the Dreamer's one-line result reaches the main agent as a brief notice that
// starts no turn. The lessons batch, a failed batch and an empty summary send none. Driven through completeAgent.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('../../work/done/__tests__/helpers/ladder-world.js')).wsMock());
vi.mock('../../agent/browser.js', () => ({ closeSession: async () => {} }));
vi.mock('../archive.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), archiveAgentConversation: () => null }));
// The step to the next batch is not under test here: only the notice is.
vi.mock('../maintenance.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), markDreamerArchivesProcessed: () => {} }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { completeAgent } from '../../agent/spawner.js';
import { getPendingEngineEvent } from '../../agent/v2/counterparty.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { resetLadderWorld } from '../../work/done/__tests__/helpers/ladder-world.js';

const DREAMER = 'dreamer';
const LINE = 'Filed 3 archives, 5 entries added';

function dreamerWith(archiveIds: string[]): void {
  const db = doneDb();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('dreamer_agent_id', ?)").run(DREAMER);
  db.prepare("INSERT INTO agents (id, name, status, classification, parent_agent, config) VALUES (?, 'Dreamer', 'working', 'sensei', ?, ?)")
    .run(DREAMER, MAIN, JSON.stringify({ persist: true, dreamerArchiveIds: archiveIds }));
  clearPlatformConfigCache();
}
const notices = (): Array<{ content: string; origin_intent: string | null }> => doneDb().prepare(
  "SELECT content, origin_intent FROM messages WHERE agent_id = ? AND lane = 'events' ORDER BY seq",
).all(MAIN) as Array<{ content: string; origin_intent: string | null }>;

beforeEach(() => { freshBoard(); resetLadderWorld(); });

describe('the Dreamer tells the main agent the result of each batch', () => {
  it('a finished batch of archives leaves one notice with the first line of the summary, and no turn is owed', async () => {
    dreamerWith(['arch-1']);
    await completeAgent(DREAMER, 'complete', `${LINE}\nDetails follow.`);
    const rows = notices();
    expect(rows).toHaveLength(1);
    expect(rows[0].origin_intent).toBe('agent_notice');
    expect(rows[0].content).toContain(LINE);
    expect(rows[0].content).toContain('Dreamer');
    expect(rows[0].content).not.toContain('Details follow');
    expect(getPendingEngineEvent(MAIN)).toBeNull();
  });

  it.each(['fallen', 'blocked'] as const)('a batch that ended %s sends nothing', async (status) => {
    dreamerWith(['arch-1']);
    await completeAgent(DREAMER, status, LINE);
    expect(notices()).toHaveLength(0);
  });

  it('an empty summary sends nothing', async () => {
    dreamerWith(['arch-1']);
    await completeAgent(DREAMER, 'complete', '');
    expect(notices()).toHaveLength(0);
  });

  it('the lessons batch, which carries no archives, sends nothing', async () => {
    dreamerWith([]);
    await completeAgent(DREAMER, 'complete', LINE);
    expect(notices()).toHaveLength(0);
  });
});
