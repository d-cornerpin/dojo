// A model server on the owner's own network reads a cold prompt slower than a hosted service: undeclared, it
// is given the local time to start answering; a hosted one is not, and a declared value stays exact.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-owners-network-patience');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { callModel, clearClientCache, type ModelCallResult } from '../model.js';
import { STREAM_IDLE_TIMEOUT_CODE } from '../stream-patience.js';

const LOCAL = 'http://127.0.0.1:8081/v1';
const HOSTED = 'https://api.example.com/v1';

const sse = (delta: Record<string, unknown>, finish: string | null): string => `data: ${JSON.stringify({
  id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }],
})}\n\n`;

// The server: silent for `ms` while it reads the prompt, then the whole answer.
const serverAnswersAfter = (ms: number) => vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  setTimeout(() => resolve(new Response(
    `${sse({ content: 'It is done.' }, null)}${sse({}, 'stop')}data: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  )), ms);
}));

async function call(baseUrl: string, declaredFirstChunkMs: number | null, answersAfterMs: number): Promise<ModelCallResult | Error> {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('box', 'Box', 'openai-compatible', ?, 'none', ?, 1, datetime('now'), datetime('now'))
  `).run(baseUrl, declaredFirstChunkMs);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m', 'box', 'M', 'm', '["text"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('courier', 'Courier', 'm', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
  const server = serverAnswersAfter(answersAfterMs);
  vi.stubGlobal('fetch', server);
  const result = callModel({
    agentId: 'courier', modelId: 'm', messages: [{ role: 'user', content: 'Is it done?' }],
    systemPrompt: 'You are a model.', tools: false,
  }).catch((e: Error) => e);
  await vi.waitFor(() => expect(server).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(answersAfterMs);
  return result;
}

beforeEach(() => {
  clearClientCache();
  mockDb.current = new Database(':memory:');
  runMigrations();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
});

describe('how long a model server is given to start answering', () => {
  it('a server on the owner\'s network with nothing declared is waited for past the hosted bound', async () => {
    expect(await call(LOCAL, null, 200_000)).toMatchObject({ content: 'It is done.' });
  });

  it('a hosted server with nothing declared is still cut at the hosted bound', async () => {
    expect(await call(HOSTED, null, 200_000)).toMatchObject({ code: STREAM_IDLE_TIMEOUT_CODE });
  });

  it('a declared value is exact on the owner\'s network too', async () => {
    expect(await call(LOCAL, 30_000, 60_000)).toMatchObject({ message: expect.stringContaining('declared 30000ms first-chunk patience') });
  });
});
