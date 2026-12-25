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
import { insertMessage } from '../../memory/message-store.js';
import { computeTurnAddress, type TurnAddress } from '../../agent/v2/turn-address.js';

const OWNER_ADDRESS = { kind: 'person', name: 'the owner', relation: 'owner', isOwner: true } as TurnAddress;
const AGENT_ADDRESS = { kind: 'agent', name: 'ranger', relation: 'agent', isOwner: false } as TurnAddress;

const marks = (): unknown => doneDb().prepare('SELECT is_pinned, is_permanent FROM vault_entries').get();
const storedSource = (agentId: string): string =>
  (doneDb().prepare('SELECT source FROM vault_entries WHERE agent_id = ?').get(agentId) as { source: string }).source;

/** The owner writes this to the main agent on the dashboard. */
const ownerWrites = (content: string): void => {
  insertMessage({ agentId: MAIN, role: 'user', content, channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }) });
};

beforeEach(() => { freshBoard(); resetReaderPoolForTest(); });

describe("the owner's own words are labelled as his", () => {
  it('a verbatim save in an owner turn is stored as the owner\'s', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.address = OWNER_ADDRESS;
    ownerWrites('Remember this word for word: “The spare key is\n in the blue binder.” Thanks!');
    const saved = await call(MAIN, 'vault_remember', { content: 'the spare key is in the blue binder', type: 'fact', verbatim: true, pin: true });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('owner');
    expect(marks()).toEqual({ is_pinned: 1, is_permanent: 1 });
    expect(saved.content).not.toContain('ordinary memory');
  });

  it('words the owner never wrote are saved whole as an ordinary memory, and the result says so', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.address = OWNER_ADDRESS;
    ownerWrites('the spare key is in the blue binder now');
    const saved = await call(MAIN, 'vault_remember', { content: 'the owner keeps the spare key in a binder', type: 'fact', verbatim: true, pin: true });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('agent');
    expect(marks()).toEqual({ is_pinned: 1, is_permanent: 0 });
    expect(doneDb().prepare('SELECT content FROM vault_entries').pluck().get()).toBe('the owner keeps the spare key in a binder');
    expect(saved.content).toContain('saved as an ordinary memory');
    expect(saved.content).toContain('It is not permanent; pass permanent: true if it must never fade.');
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
