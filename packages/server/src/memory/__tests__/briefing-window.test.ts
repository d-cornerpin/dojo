// What a generated briefing is written from: the newest summaries on top, never one the owner removed, and the
// failures the audit log holds.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../embeddings.js', () => ({ queueEmbedding: () => {}, refreshEmbedding: () => {} }));
vi.mock('../../agent/model.js', () => ({
  callModel: vi.fn(async (_a: unknown) => ({ content: 'BRIEFING-OK' })),
}));
vi.mock('../../work/obligations.js', () => ({ buildAgedWorkBriefSection: () => null }));

import { runMigrations } from '../../db/migrations.js';
import { callModel } from '../../agent/model.js';
import { generateBriefing } from '../briefing.js';
import { createLeafSummary, purgeSummary } from '../dag.js';
import { auditLog } from '../../agent/tools/util.js';

const AGENT = 'agent-briefing-window';
const MODEL = 'model-briefing-window';
const db = (): Database.Database => mockDb.current!;
const ids: string[] = [];

beforeEach(() => {
  vi.mocked(callModel).mockClear();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p-bw', 'P', 'openai-compatible', 'api_key')").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
                VALUES (?, 'p-bw', 'M', 'm', '["text"]', 32000, 4096, 1)`).run(MODEL);
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'Briefing Desk', ?, 'idle', '{}')").run(AGENT, MODEL);
  ids.length = 0;
  for (let i = 1; i <= 25; i++) {
    const at = `2026-10-${String(i).padStart(2, '0')} 00:00:00`;
    ids.push(createLeafSummary(AGENT, `NOTE-${i}.`, 5, [], at, at).id);
  }
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

/** The material the briefing actually sent to the model. */
async function briefingInput(): Promise<string> {
  await generateBriefing(AGENT, MODEL);
  const calls = vi.mocked(callModel).mock.calls;
  expect(calls.length, 'the briefing never reached the model').toBe(1);
  return String(calls[0][0].messages[0].content);
}

describe('what a briefing is written from', () => {
  it('the newest 20 of 25 summaries, and not one the owner removed', async () => {
    purgeSummary(ids[24]);
    const input = await briefingInput();
    const sent = [...input.matchAll(/NOTE-(\d+)\./g)].map((m) => Number(m[1]));
    expect(sent).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
    expect(input).not.toContain('[removed by the owner]');
  });

  it('counts a failure recorded in the audit log', async () => {
    auditLog(AGENT, 'tool_call', 'a-target', 'error');
    expect(await briefingInput()).toContain('Errors (24h): 1');
  });
});
