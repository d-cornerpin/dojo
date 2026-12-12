// The "Alternatives" list is added after a permission refusal, read from the result's error code:
// a refusal needs no particular words, and a rate limit gets no permission advice.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../permissions.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getAgentPermissions: () => ({}) }));
vi.mock('../../../../tools/surface.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getFilteredTools: () => [] }));

import { runMigrations } from '../../../../../db/migrations.js';
import { recordToolResultEffects } from '../post-result.js';
import { initState } from '../../../state.js';

const AGENT = 'agent-a';
/** One refused `kill_agent` result through the real post-result seam: the text the model then reads. */
async function resultOf(content: string, errorCode: string): Promise<string> {
  const state = initState({
    agentId: AGENT, contextWindow: 100000, isAutoRouted: false, configuredModelId: 'm',
    turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: false,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  } as never);
  const r = await recordToolResultEffects(
    state, { id: 'c1', name: 'kill_agent', arguments: {} } as never,
    { toolCallId: 'c1', name: 'kill_agent', content, isError: true, errorCode } as never,
    { agentId: AGENT, turnNumber: 1, db: mockDb.current!, counterparty: { kind: 'none' }, persistRoutingMarker: () => undefined } as never,
  );
  return r.toolResult.content;
}

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(mockDb.current); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the permission hint follows the refusal code', () => {
  it('a permission refusal gets the alternatives, whatever its words', async () => {
    expect(await resultOf('Permission denied: only the primary agent can call kill_agent.', 'PERMISSION_DENIED')).toContain('Alternatives:');
  });

  it('a rate limit gets no permission advice, even when its text says [BLOCKED]', async () => {
    expect(await resultOf('[BLOCKED] kill_agent is rate limited, try again in a minute.', 'RATE_LIMITED')).not.toContain('Alternatives:');
  });
});
