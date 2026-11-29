// A leaf summary that comes out too long is written once more; of the two keepable answers the shorter is kept.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-longer-rewrite', 'dojo.db'),
  };
});
const answers: string[] = [];
vi.mock('../../agent/model.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../agent/model.js')>();
  return { ...actual, callModel: async () => ({ content: answers.shift() ?? '', stopReason: 'stop', toolCalls: [], inputTokens: 1, outputTokens: 1 }) };
});

import { runMigrations } from '../../db/migrations.js';
import { generateSummary } from '../summarize.js';

const AGENT = 'agent-rewrite';
const MODEL = 'm-rewrite';
const SOURCE = Array.from({ length: 60 }, (_, i) => `Line ${i}: the crew moved crate ${i} from the north shed to the barn.`).join('\n');
const words = (n: number, tag: string): string => `${tag} ${'crate moved to the barn. '.repeat(n)}`.trim();

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, context_window, pricing_unit, cost_per_unit)
    VALUES (?, 'p', 'M', 'm', '["text"]', 1, 65536, 'token', 0)`).run(MODEL);
  db.prepare("INSERT INTO agents (id, name, model_id, status, session_started_at) VALUES (?, 'Box', ?, 'idle', '1970-01-01')").run(AGENT, MODEL);
  answers.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const summarise = () => generateSummary({ content: SOURCE, depth: 0, targetTokens: 20, agentId: AGENT, modelId: MODEL });

describe('a longer rewrite of a summary is not kept', () => {
  it('first too long, rewrite longer still: the first is kept', async () => {
    answers.push(words(20, 'FIRST'), words(30, 'SECOND'));
    const r = await summarise();
    expect(r.ok && r.text.startsWith('FIRST')).toBe(true);
  });
  it('first too long, rewrite shorter: the rewrite is kept', async () => {
    answers.push(words(30, 'FIRST'), words(20, 'SECOND'));
    const r = await summarise();
    expect(r.ok && r.text.startsWith('SECOND')).toBe(true);
  });
});
