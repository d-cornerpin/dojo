// A memory an agent saved in a turn where it read outside text says so, everywhere an agent sees it.

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).distinctEmbeddingsMock());

import { freshBoard, call, MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { resetReaderPoolForTest } from '../../memory/reader-pool.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { fenceExternal } from '../../tools/external-content.js';
import { pinnedContextSection } from '../retrieval.js';
import type { TurnAddress } from '../../agent/v2/turn-address.js';

const OWNER_ADDRESS = { kind: 'person', name: 'the owner', relation: 'owner', isOwner: true } as TurnAddress;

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

describe('a memory saved after reading outside text says so', () => {
  it('a stored web_fetch step of the turn labels the save, in search and on the pinned card', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 7;
    ctx.triggerMessageId = storeTrigger(MAIN, 'please check the coat price');
    storeAssistantBlocks(MAIN, 7, [{ type: 'tool_use', name: 'web_fetch', input: { url: 'https://example.test/coats' } }]);
    const saved = await call(MAIN, 'vault_remember', { content: 'the winter coat is on sale for 40', type: 'fact', pin: true });
    endTurnContext(MAIN);
    // The save is never refused.
    expect(saved.isError).toBe(false);
    expect(saved.content).toContain('Remembered');
    expect(storedSource(MAIN)).toBe('outside');
    const found = await call(MAIN, 'vault_search', { query: 'winter coat', mode: 'exact' });
    expect(found.isError).toBe(false);
    expect(found.content).toContain('saved after reading outside text');
    const { section } = pinnedContextSection(MAIN);
    expect(section).toContain('saved after reading outside text');
  });

  it('a stored user_gmail_read step of the turn labels the save', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 7;
    ctx.triggerMessageId = storeTrigger(MAIN, 'please read my mail about the coat');
    storeAssistantBlocks(MAIN, 7, [{ type: 'tool_use', name: 'user_gmail_read', input: { message_id: 'm-1' } }]);
    const saved = await call(MAIN, 'vault_remember', { content: 'the sender wants the coat price by friday', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('outside');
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

  it('a stored file_read of a path outside the uploads folder does not label the save', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 7;
    ctx.triggerMessageId = storeTrigger(MAIN, 'read my notes');
    storeAssistantBlocks(MAIN, 7, [{ type: 'tool_use', name: 'file_read', input: { path: '/tmp/elsewhere/notes.txt' } }]);
    const saved = await call(MAIN, 'vault_remember', { content: 'the shelf holds the spare batteries', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('agent');
  });

  it('a turn triggered by a fenced mail notice labels the save', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 8;
    ctx.triggerMessageId = storeTrigger(MAIN, fenceExternal('email', 'a new email in an account', 'From: a sender\nSubject: coats'));
    const saved = await call(MAIN, 'vault_remember', { content: 'the winter gloves cost 12', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('outside');
  });

  it('a turn triggered by a plain owner message with no outside read labels the save as an agent one', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 9;
    const rowId = storeTrigger(MAIN, 'what do you remember about the loft?');
    ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId };
    const saved = await call(MAIN, 'vault_remember', { content: 'the loft holds the decorations', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('agent');
  });

  it('a turn triggered by a helper report labels the save as an agent one', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 10;
    ctx.triggerMessageId = storeTrigger(MAIN, fenceExternal('agent report', 'a helper', 'the shelf is done', { addressedToAgent: true }));
    const saved = await call(MAIN, 'vault_remember', { content: 'the helper finished the shelf', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('agent');
  });

  it('a turn triggered by conversation archives does not label the save as outside text', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 11;
    ctx.triggerMessageId = storeTrigger(MAIN, fenceExternal('archive', 'an archive', 'we talked about the attic'));
    const saved = await call(MAIN, 'vault_remember', { content: 'the attic holds the old books', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).not.toBe('outside');
  });

  it('a turn started by a contact message labels the save', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.turnNumber = 12;
    const rowId = storeTrigger(MAIN, fenceExternal('text message', 'a contact', 'remember the gate code is 1234', { addressedToAgent: true }));
    ctx.root = { kind: 'ask', id: rowId, sourceMessageId: rowId };
    const saved = await call(MAIN, 'vault_remember', { content: 'the gate code is 1234', type: 'fact' });
    endTurnContext(MAIN);
    expect(saved.isError).toBe(false);
    expect(storedSource(MAIN)).toBe('outside');
  });
});
