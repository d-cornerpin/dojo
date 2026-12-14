// The everyday nightly Dreams report (a cycle that ran and finalized, not one resumed after a restart) opens
// with the Since sentence when a previous report exists, and with the completion line when none does.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getReadOnlyDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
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
import { archiveConversation, markConversationProcessed } from '../store.js';
import { runDreamingCycle, spawnNextDreamerBatch } from '../maintenance.js';

const WORKER = 'agent-worker';
const DAY = 86_400_000;
const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const TALK = Array.from({ length: 40 }, (_, i) => ({ id: `m-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Step ${i} of the garden plan: ${'the raised beds need compost and a drip line before spring planting. '.repeat(14)}`,
  createdAt: '2026-11-17 09:00:00' }));

let db: Database.Database;
let archiveId: string;

function turn(startedAt: number): void {
  db.prepare(`INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, source_message_id,
      started_at, ended_at, exit_reason, answered, effectful_calls)
    VALUES (?, 1, NULL, NULL, NULL, NULL, ?, ?, 'answered', 1, 1)`).run(WORKER, sqlTime(startedAt), sqlTime(startedAt + 60_000));
}

function costRecord(usd: number, atMs: number): void {
  db.prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at)
    VALUES ('c-1', ?, 'm-1', 'p-1', 10, 20, ?, ?)`).run(WORKER, usd, sqlTime(atMs));
}

function previousReport(atMs: number): void {
  db.prepare(`INSERT INTO dream_reports (id, report_text, created_at) VALUES ('old', 'earlier report', ?)`).run(sqlTime(atMs));
}

const newestReportText = (): string =>
  (db.prepare(`SELECT report_text FROM dream_reports WHERE id != 'old' ORDER BY created_at DESC LIMIT 1`).get() as { report_text: string }).report_text;

beforeEach(() => {
  handleMessage.mockClear();
  db = new Database(':memory:');
  mockDb.current = db;
  runMigrations(db);
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
              VALUES ('m', 'p', 'M', 'm', '["text"]', 200000, 4096, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('primary', 'Main', 'm', 'idle', '{}')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, parent_agent, config) VALUES ('dreamer', 'Dreamer', 'm', 'idle', 'primary', '{}')").run();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
  archiveId = archiveConversation({ agentId: 'primary', messages: TALK, messageCount: 40, tokenCount: 10_000, earliestAt: '2026-11-17 09:00:00', latestAt: '2026-11-17 10:00:00' });
});
afterEach(() => { db.close(); mockDb.current = null; });

// The everyday path: the nightly cycle wakes the Dreamer, its batch comes back filed, nothing remains, finalize writes the report.
async function runFinishedCycle(): Promise<void> {
  await runDreamingCycle();
  await vi.waitFor(() => expect(handleMessage).toHaveBeenCalledTimes(1));
  markConversationProcessed(archiveId);
  await spawnNextDreamerBatch('primary');
}

describe('the everyday dream report opens with the since sentence', () => {
  it('opens the finished cycle report with the Since sentence when a previous report exists', async () => {
    const now = Date.now();
    previousReport(now - 2 * DAY);
    turn(now - DAY);
    costRecord(0.5, now - DAY);
    await runFinishedCycle();
    const [first, second] = newestReportText().split('\n');
    expect(first).toMatch(/^Since /);
    expect(first).toContain('piece of work ran without you');
    expect(second).toMatch(/^Dream cycle complete/);
    expect(second).not.toContain('mid-cycle restart');
  });

  it('opens it with the completion line when there is no previous report', async () => {
    await runFinishedCycle();
    expect(newestReportText().split('\n')[0]).toMatch(/^Dream cycle complete/);
  });
});
