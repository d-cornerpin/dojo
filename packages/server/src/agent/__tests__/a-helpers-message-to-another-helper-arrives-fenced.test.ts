// What one helper tells another arrives marked as a report to read, not an order: a message is fenced unless its sender
// stands above the receiver (the main agent, a service agent, the engine, or the agent that made the receiver).
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { getAgentRuntime } from '../runtime.js';
import { deliverA2AMessage } from '../a2a-transport.js';
import { freshReplyDb, testDb, AGENT } from '../v2/__tests__/helpers/reply-sender.js';

const PM = 'agent-pm';
const FIRST = 'helper-first';
const SECOND = 'helper-second';
const OF_FIRST = 'helper-of-first';
const FENCE = /\[EXTERNAL agent report [0-9a-f]{8} from /;
vi.spyOn(getAgentRuntime(), 'handleMessage').mockResolvedValue('ran' as never);

beforeEach(() => {
  freshReplyDb(runMigrations);
  const db = testDb();
  for (const [key, value] of [['primary_agent_id', AGENT], ['pm_agent_id', PM]]) {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
  }
  clearPlatformConfigCache();
  const agent = db.prepare("INSERT INTO agents (id, name, status, classification, parent_agent, created_by) VALUES (?, ?, 'idle', ?, ?, ?)");
  agent.run(PM, 'Porter', 'sensei', null, 'system');
  agent.run(FIRST, 'First helper', 'apprentice', AGENT, AGENT);     // made by the main agent
  agent.run(SECOND, 'Second helper', 'apprentice', AGENT, AGENT);   // made by the main agent
  agent.run(OF_FIRST, 'Helper of the first', 'apprentice', FIRST, FIRST);   // made by the first helper
});

let n = 0;
/** One message through the real transport; returns the row the receiver's model reads. */
async function received(from: string, to: string): Promise<string> {
  n += 1;
  const r = await deliverA2AMessage({ intent: 'STATUS', threadId: `thread-fence-${n}`, requiresResponse: false,
    payload: `The crate count is ${40 + n}.`, toAgent: to, fromAgent: from } as never);
  expect(r.delivered, String(r.reason)).toBe(true);
  return (testDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND lane = 'a2a' ORDER BY seq DESC LIMIT 1").get(to) as { content: string }).content;
}

describe("a helper's message to another helper arrives fenced", () => {
  it('helper to helper, both made by the main agent: fenced', async () => {
    expect(await received(FIRST, SECOND)).toMatch(FENCE);
  });

  it('a helper to the helper that made it: fenced', async () => {
    expect(await received(OF_FIRST, FIRST)).toMatch(FENCE);
  });

  it('a helper to the helper it made: not fenced, the maker directs its helper', async () => {
    expect(await received(FIRST, OF_FIRST)).not.toMatch(FENCE);
  });

  it('the main agent to a helper: not fenced', async () => {
    expect(await received(AGENT, FIRST)).not.toMatch(FENCE);
  });

  it('a helper to the main agent: fenced, as before', async () => {
    expect(await received(FIRST, AGENT)).toMatch(FENCE);
  });

  it('the project manager to a helper: not fenced', async () => {
    expect(await received(PM, FIRST)).not.toMatch(FENCE);
  });
});
