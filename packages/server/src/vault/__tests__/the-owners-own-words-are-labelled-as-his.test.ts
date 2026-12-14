// In a turn that serves him, only the owner's own word-for-word words are stored as his; an agent's own
// save, a standing instruction included, is not.

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).distinctEmbeddingsMock());

import { freshBoard, call, MAIN, WORKER } from '../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { getDreamerAgentId } from '../../config/platform.js';
import { resetReaderPoolForTest } from '../../memory/reader-pool.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { computeTurnAddress, type TurnAddress } from '../../agent/v2/turn-address.js';

const OWNER_ADDRESS = { kind: 'person', name: 'the owner', relation: 'owner', isOwner: true } as TurnAddress;
const AGENT_ADDRESS = { kind: 'agent', name: 'ranger', relation: 'agent', isOwner: false } as TurnAddress;

const storedSource = (agentId: string): string =>
  (doneDb().prepare('SELECT source FROM vault_entries WHERE agent_id = ?').get(agentId) as { source: string }).source;

beforeEach(() => { freshBoard(); resetReaderPoolForTest(); });

describe("the owner's own words are labelled as his", () => {
  it('a verbatim save in an owner turn is stored as the owner\'s', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.address = OWNER_ADDRESS;
    const saved = await call(MAIN, 'vault_remember', { content: 'the spare key is in the blue binder', type: 'fact', verbatim: true });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('owner');
  });

  it('the same verbatim save by a helper in a turn that serves another agent is stored as an agent one', async () => {
    const ctx = openTurnContext(WORKER);
    ctx.address = AGENT_ADDRESS;
    const saved = await call(WORKER, 'vault_remember', { content: 'the spare key is in the blue binder', type: 'fact', verbatim: true });
    endTurnContext(WORKER);
    expect(saved.isError).toBe(false);
    expect(storedSource(WORKER)).toBe('agent');
  });

  it('a save by the Dreamer is stored as dreamer even in a turn addressed as the owner', async () => {
    const ctx = openTurnContext(getDreamerAgentId());
    ctx.address = OWNER_ADDRESS;
    const saved = await call(getDreamerAgentId(), 'vault_remember', { content: 'the owner never uses the side door', type: 'fact', verbatim: true });
    endTurnContext(getDreamerAgentId());
    expect(saved.isError).toBe(false);
    expect(storedSource(getDreamerAgentId())).toBe('dreamer');
  });

  it('a verbatim standing instruction saved in an engine turn is stored as an agent one', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.address = computeTurnAddress({
      counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'dashboard', senderId: null, threadId: null, senderIsAgent: false },
      autoRoutes: true, isEngineTurn: true, isNotificationTurn: false, inboundChannel: null, inboundContext: null,
    });
    const saved = await call(MAIN, 'vault_remember', { content: 'always keep the ladder by the shed', type: 'fact', verbatim: true });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('agent');
  });

  it('a standing instruction without verbatim in an owner turn is stored as an agent one', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.address = OWNER_ADDRESS;
    const saved = await call(MAIN, 'vault_remember', { content: 'From now on, always keep the ladder by the shed', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('agent');
  });
});
