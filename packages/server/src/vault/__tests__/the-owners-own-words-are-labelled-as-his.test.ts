// In a turn that serves him, only the owner's own word-for-word words are stored as his; an agent's own
// save, a standing instruction included, is not.

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// A different vector per call, so the duplicate check never merges two test facts.
vi.mock('../../memory/embeddings.js', () => {
  let n = 0;
  return {
    generateEmbedding: async () => { const v = new Float32Array(8); v[n++ % 8] = 1; return v; },
    queueEmbedding: () => undefined,
    storeEmbedding: async () => undefined,
    refreshEmbedding: () => undefined,
    getEmbeddingStatus: () => ({}),
  };
});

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

let n = 0;

/** A stored assistant row of `turn`: the content blocks the engine stores for the model's step. */
function storeAssistantBlocks(agentId: string, turn: number, blocks: unknown[]): void {
  const at = Date.now();
  doneDb().prepare(
    `INSERT INTO messages (id, agent_id, lane, role, content, authorized, turn_number, sent_at, created_at)
     VALUES (?, ?, 'owner', 'assistant', ?, 1, ?, ?, ?)`,
  ).run(`msg-${++n}`, agentId, JSON.stringify(blocks), turn, at, at);
}

/** The row that woke the turn (its trigger); returns its id. */
function storeTrigger(agentId: string, content: string): string {
  const id = `msg-${++n}`;
  const at = Date.now();
  doneDb().prepare(
    `INSERT INTO messages (id, agent_id, lane, role, content, authorized, sent_at, created_at)
     VALUES (?, ?, 'owner', 'user', ?, 1, ?, ?)`,
  ).run(id, agentId, content, at, at);
  return id;
}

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

  it('a verbatim save in an owner turn that read a web page is stored as outside', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 7;
    ctx.triggerMessageId = storeTrigger(MAIN, 'please check the coat price');
    storeAssistantBlocks(MAIN, 7, [{ type: 'tool_use', name: 'web_fetch', input: { url: 'https://example.test/coats' } }]);
    ctx.address = OWNER_ADDRESS;
    const saved = await call(MAIN, 'vault_remember', { content: 'the winter coat is on sale for 40', type: 'fact', verbatim: true });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('outside');
  });
});