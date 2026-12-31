// A conversation discarded, or a message taken out of one, while the Dreamer works is not in any batch sent
// afterwards, though its text was already queued.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPrimaryAgentId: () => 'primary', getDreamerAgentId: () => 'dreamer', isSetupCompleted: () => true,
}));
const handleMessage = vi.hoisted(() => vi.fn(async (_id: string, _text: string) => undefined));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));
vi.mock('../../agent/primary-ready.js', () => ({ primaryReady: () => true }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/spawner.js', () => ({ spawnAgent: vi.fn() }));
vi.mock('../../agent/v2/counterparty.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), rehomeUnclaimedEngineEvents: vi.fn() }));
vi.mock('../../agent/session-forget.js', () => ({ forgetSessionScratch: vi.fn(async () => undefined) }));
vi.mock('../../memory/shape-judgment.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), settleFiller: vi.fn(async () => undefined) }));

import { runMigrations } from '../../db/migrations.js';
import { archiveConversation, discardConversation, removeArchiveMessage } from '../archive-store.js';
import { markDreamerArchivesProcessed, runDreamingCycle } from '../maintenance.js';
import { settleFiller } from '../../memory/shape-judgment.js';

// Each archive is too large to share a batch with another at this window.
const talk = (topic: string) => Array.from({ length: 4 }, (_, i) => ({
  id: `${topic}-${i}`, role: i % 2 ? 'assistant' : 'user', content: `${topic} line ${i}: ${`more about the ${topic} plan. `.repeat(50)}`,
}));
const archive = (topic: string): string => archiveConversation({
  agentId: 'primary', messages: talk(topic), messageCount: 4, tokenCount: 1500, earliestAt: '2026-11-17 09:00:00', latestAt: '2026-11-17 10:00:00',
});
const sent = (): string => handleMessage.mock.calls.map((c) => c[1]).join('\n');
let ids: string[] = [];

beforeEach(async () => {
  handleMessage.mockClear();
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
              VALUES ('m', 'p', 'M', 'm', '["text"]', 10000, 4096, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('primary', 'Main', 'm', 'idle', '{}')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, parent_agent, config) VALUES ('dreamer', 'Dreamer', 'm', 'idle', 'primary', '{}')").run();
  ids = [archive('garden'), archive('harbour')];
  await runDreamingCycle();
  expect(sent()).not.toContain('harbour line 1');
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a discarded conversation leaves the queue of the Dreamer', () => {
  it('a discarded archive that was queued is never sent', async () => {
    discardConversation(ids[1]);
    markDreamerArchivesProcessed('dreamer');
    await new Promise((r) => setTimeout(r, 100));
    expect(sent()).not.toContain('harbour line 1');
  });

  it('a second Run asked for while the Dreamer works does not send a discarded archive', async () => {
    discardConversation(ids[1]);
    mockDb.current!.prepare("UPDATE agents SET status = 'working' WHERE id = 'dreamer'").run();
    expect((await runDreamingCycle()).reason).toBe('already_running');
    markDreamerArchivesProcessed('dreamer');
    await new Promise((r) => setTimeout(r, 100));
    expect(sent()).not.toContain('harbour line 1');
  });

  it('an archive discarded while a run is still sorting is left out, and the run goes on with the rest', async () => {
    handleMessage.mockClear();
    vi.mocked(settleFiller).mockImplementationOnce(async () => { discardConversation(ids[0]); });
    await runDreamingCycle();
    expect(sent()).toContain('harbour line 1');
    expect(sent()).not.toContain('garden line 1');
  });

  it('a queued archive with a message taken out is sent without it', async () => {
    expect(removeArchiveMessage(ids[1], 'harbour-2')).toBe(true);
    markDreamerArchivesProcessed('dreamer');
    await vi.waitFor(() => expect(sent()).toContain('harbour line 1'));
    expect(sent()).not.toContain('harbour line 2');
  });
});
