// The agent's own answer says, while a turn runs, whether that turn answers a person and whether an owner's
// message waits behind it, so a page that was away knows whether it is still waited on.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'queued', getAgentUptime: () => 0 }) }));
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { freshReplyDb, testDb } from '../../../agent/v2/__tests__/helpers/reply-sender.js';
import { endTurnContext, openTurnContext } from '../../../agent/turn-context.js';
import { submitUserMessage } from '../chat.js';
import { agentsRouter } from '../agents.js';

const AGENT = 'main';
const awaited = async () => ((await (await agentsRouter.request(`/${AGENT}`)).json()) as { data: { awaited?: unknown } }).data.awaited;

beforeEach(() => {
  endTurnContext(AGENT);
  freshReplyDb(runMigrations);
  testDb().prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Main', 'working', '1970-01-01')").run(AGENT);
});

describe('whether a reply is still waited on', () => {
  it.each([
    { turnForPerson: true, ownerWaiting: false },
    { turnForPerson: true, ownerWaiting: true },
    { turnForPerson: false, ownerWaiting: false },
    { turnForPerson: false, ownerWaiting: true },
  ])('turn for a person: $turnForPerson, owner message waiting: $ownerWaiting', async (facts) => {
    openTurnContext(AGENT).convKey = facts.turnForPerson ? 'dashboard:owner' : null;
    if (facts.ownerWaiting) expect((await submitUserMessage(AGENT, 'and one more thing')).ok).toBe(true);
    expect(await awaited()).toEqual(facts);
  });

  it('says nothing while no turn has said whom it serves', async () => {
    expect(await awaited()).toBeUndefined();
    openTurnContext(AGENT);
    expect(await awaited()).toBeUndefined();
  });
});
