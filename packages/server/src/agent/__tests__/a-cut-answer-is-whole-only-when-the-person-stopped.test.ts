// An answer cut on the wire by a time bound or by the engine is a cut call for whoever asked, never a whole answer.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Database from 'better-sqlite3';

const mock = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mock.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../router/selector.js', async (orig) => ({ ...(await orig<object>()), selectModel: () => ({ modelId: 'm-local' }) }));

import { runMigrations } from '../../db/migrations.js';
import { askPicture } from '../ask-picture.js';
import { askText } from '../ask-text.js';
import { abortInFlight } from '../shared-state.js';

const HALF = 'The first half of the answer';
/** What cuts the call once its first half has had time to arrive; the stream then says nothing more. */
let cut: () => void;
let server: http.Server;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'local', choices: [{ index: 0, delta: { role: 'assistant', content: HALF }, finish_reason: null }] })}\n\n`);
    setTimeout(() => cut(), 200);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  const db = new Database(':memory:');
  mock.db = db;
  runMigrations();
  db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('local', 'Local', 'openai-compatible', ?, 'none', 1)")
    .run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
    VALUES ('m-local', 'local', 'Local', 'local', '["text","vision"]', 32768, 4096, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('courier', 'Courier', 'm-local', 'idle', '{}')").run();
});

describe('an answer cut before it finished', () => {
  it('by the time bound of a page question: the reader is told it was abandoned', async () => {
    const bound = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(bound.signal);
    cut = () => bound.abort();
    try {
      expect(await askText('courier', 'When is it?', 'A long page.', 'Page')).toEqual({ skipped: expect.stringContaining('was abandoned') });
    } finally { timeout.mockRestore(); }
  });

  it.each(['urgent-preempt', 'turn-teardown'])('by %s: a picture description is not handed back as whole', async (reason) => {
    cut = () => { abortInFlight('courier', reason); };
    const model = { modelId: 'm-local', apiModelId: 'local', providerId: 'local' } as never;
    await expect(askPicture('courier', model, { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' }, 'What is it?', 'Describe it.')).rejects.toThrow(/abort/i);
  });
});
