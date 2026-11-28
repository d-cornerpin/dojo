// Drives the real callModel against a real HTTP stub that stalls like a local
// inference server, and proves the patience a provider row declares is what bounds the stream.
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// src/home.js is the only place ~/.dojo resolves, so mocking it redirects the test home.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-t64b-patience');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t64b-patience', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { clearSecretsCache } from '../../config/loader.js';
import { callModel, clearClientCache, STREAM_IDLE_TIMEOUT_ERROR, STREAM_FIRST_CHUNK_TIMEOUT_ERROR, STREAM_FIRST_CHUNK_TIMEOUT_MS, STREAM_IDLE_TIMEOUT_MS, type ModelCallResult } from '../model.js';
import { resolveStreamPatience, DECLARED_PATIENCE_EXCEEDED_CODE, STREAM_IDLE_TIMEOUT_CODE } from '../stream-patience.js';
import { AgentError } from '../errors.js';
import { FX, FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

// Two cases deliberately wait out a declared bound, so the per-case timeout is raised.
vi.setConfig({ testTimeout: 20_000 });

const FAKE_DOJO = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-t64b-patience', '.dojo');

// The stub is a local inference server: headers at once, then silence; the flags pick which silence.
const behaviour = { preFirstChunkMs: 0, midStreamStallMs: 0, ackOnlyBeforeStall: false };

let server: http.Server;
let stubUrl = '';
let requests = 0;

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;

const chunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
  sse({
    id: 'chatcmpl-t64b', object: 'chat.completion.chunk', created: 0, model: 'local-ds4',
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'local-ds4', object: 'model' }] }));
      return;
    }
    if (!req.url?.startsWith('/v1/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    requests += 1;
    // The body is drained first because a real server has to read the prompt before answering.
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      const finish = (): void => {
        // Sent whole normally, in two pieces when asked to stall: the client still reads 'It is done.'.
        res.write(chunk({ content: behaviour.midStreamStallMs > 0 ? 'is done.' : 'It is done.' }));
        res.write(chunk({}, 'stop'));
        res.write(sse({
          id: 'chatcmpl-t64b', object: 'chat.completion.chunk', created: 0, model: 'local-ds4',
          choices: [], usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
        }));
        res.end('data: [DONE]\n\n');
      };
      const afterFirst = (): void => {
        // Content-free ack frame: local servers send it once generation is queued; proves the socket is open.
        res.write(chunk({ role: 'assistant', content: '' }));
        if (behaviour.ackOnlyBeforeStall) {
          // Only the ack landed: nothing is generated yet, so the first-chunk bound is the one on this wait.
          setTimeout(finish, behaviour.midStreamStallMs);
          return;
        }
        if (behaviour.midStreamStallMs > 0) {
          // A genuine mid-stream stall: real generated content first, then silence.
          res.write(chunk({ content: 'It ' }));
          setTimeout(finish, behaviour.midStreamStallMs);
        } else finish();
      };
      if (behaviour.preFirstChunkMs > 0) setTimeout(afterFirst, behaviour.preFirstChunkMs);
      else afterFirst();
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
});

/** Write a provider + model pair whose row declares (or does not declare) its patience. */
const seedProvider = (firstChunkMs: number | null, idleMs: number | null): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('local', 'Local DS4', 'openai-compatible', ?, 'none', ?, ?, 1, datetime('now'), datetime('now'))
  `).run(stubUrl, firstChunkMs, idleMs);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-local', 'local', 'Local DS4', 'local-ds4', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('${FXID.n4}', '${FX.n4}', 'm-local', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

const call = (): Promise<ModelCallResult> => callModel({
  agentId: FXID.n4,
  modelId: 'm-local',
  messages: [{ role: 'user', content: 'Is it done?' }],
  systemPrompt: 'You are a local model.',
  tools: false,
});

beforeEach(() => {
  fs.rmSync(path.join(FAKE_DOJO, 'secrets.yaml'), { force: true });
  clearSecretsCache();
  clearClientCache();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  behaviour.preFirstChunkMs = 0;
  behaviour.midStreamStallMs = 0;
  behaviour.ackOnlyBeforeStall = false;
  requests = 0;
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('T64b — the first-token bound is the provider\'s to declare', () => {
  it('RED: a bound shorter than the server\'s prompt processing kills the call', async () => {
    behaviour.preFirstChunkMs = 1_200;
    seedProvider(300, null);
    await expect(call()).rejects.toThrow(STREAM_FIRST_CHUNK_TIMEOUT_ERROR);
    await expect(call()).rejects.not.toThrow(STREAM_IDLE_TIMEOUT_ERROR);
    expect(requests).toBe(2); // two calls above, one request each: callModel itself never retries
  });

  it('T81a RED: the declared-patience exhaustion carries its OWN code, distinct from idle', async () => {
    behaviour.preFirstChunkMs = 1_200;
    seedProvider(300, null);
    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    expect((err as AgentError).code).not.toBe(STREAM_IDLE_TIMEOUT_CODE);
    // a cold re-dial would restart a doomed prefill, so this error must never be retried
    expect((err as AgentError).retryable).toBe(false);
  });

  it('T81a: the message names the prompt size and the declared patience, for the human who reads it', async () => {
    behaviour.preFirstChunkMs = 1_200;
    seedProvider(300, null);
    const err = await call().catch((e: unknown) => e);
    expect((err as AgentError).message).toMatch(/~\d+ estimated prompt tokens/);
    expect((err as AgentError).message).toContain('declared 300ms first-chunk patience');
  });

  it('T72b: an ACK frame does not spend the declared prompt-processing grant', async () => {
    // The declared idle bound is well below the wait: only the first-chunk bound can carry this.
    behaviour.ackOnlyBeforeStall = true;
    behaviour.midStreamStallMs = 1_200;
    seedProvider(6_000, 120);
    const result = await call();
    expect(result.content).toBe('is done.');
  });

  it('GREEN: the SAME wait, on the SAME server, carried by a longer declared bound', async () => {
    behaviour.preFirstChunkMs = 1_200;
    seedProvider(6_000, null);
    const result = await call();
    expect(result.content).toBe('It is done.');
  });
});

// The declared idle bound, not the standing default, is what actually cuts a stalled stream.
describe('T64b — the idle bound is separately the provider\'s to declare', () => {
  it('a short declared idle bound cuts the stream at that bound', async () => {
    behaviour.midStreamStallMs = 1_200;
    seedProvider(6_000, 300);
    // A 1,200 ms pause sits under the standing default bound, so the declared 300 ms is what cuts.
    await expect(call()).rejects.toThrow(STREAM_IDLE_TIMEOUT_ERROR);
  });

  it('GREEN: the same stall, on the same server, carried by a longer declared idle bound', async () => {
    behaviour.midStreamStallMs = 1_200;
    seedProvider(6_000, 6_000);
    const result = await call();
    expect(result.content).toBe('It is done.');
  });

  it('a generous first-token bound does NOT silently widen the idle bound', async () => {
    behaviour.preFirstChunkMs = 400;
    behaviour.midStreamStallMs = 1_200;
    seedProvider(6_000, 300);
    await expect(call()).rejects.toThrow(STREAM_IDLE_TIMEOUT_ERROR);
  });

  it('WAS PINNED AS A DEFECT, NOW ASSERTS THE FIX: a mid-stream stall is raised, not shipped', async () => {
    behaviour.midStreamStallMs = 1_200;
    seedProvider(6_000, 300);
    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('stream_idle_timeout');
    expect((err as AgentError).retryable).toBe(true);
    expect((err as AgentError).message).toContain(STREAM_IDLE_TIMEOUT_ERROR);
  });

  it('T81a CONTROL: a genuine mid-stream stall never picks up the declared-patience code or clause', async () => {
    behaviour.midStreamStallMs = 1_200;
    seedProvider(6_000, 300);
    const err = await call().catch((e: unknown) => e);
    expect((err as AgentError).code).not.toBe(DECLARED_PATIENCE_EXCEEDED_CODE);
    // A mid-stream stall says nothing about prompt size, so the message must not guess at one.
    expect((err as AgentError).message).not.toMatch(/estimated prompt tokens/);
  });
});

describe('T64b — CONTROL: a provider that declares nothing is untouched', () => {
  it('resolves to exactly the two standing constants', () => {
    seedProvider(null, null);
    const row = mockDb.current!.prepare(
      'SELECT first_chunk_timeout_ms AS f, stream_idle_timeout_ms AS i FROM providers WHERE id = ?',
    ).get('local') as { f: number | null; i: number | null };
    expect(row).toEqual({ f: null, i: null });
    expect(resolveStreamPatience({ firstChunkTimeoutMs: row.f, streamIdleTimeoutMs: row.i }))
      .toEqual({
        firstChunkMs: STREAM_FIRST_CHUNK_TIMEOUT_MS,
        idleMs: STREAM_IDLE_TIMEOUT_MS,
        // Whether patience was declared decides if the loop's retry survives, so the resolver states it.
        firstChunkDeclared: false,
        // toEqual is exact: what a defaulted row resolves to is a fact about every caller.
        idleDeclared: false,
      });
  });

  it('and its call round-trips exactly as it always did', async () => {
    seedProvider(null, null);
    const result = await call();
    expect(result.content).toBe('It is done.');
    // The provider said 'stop'; the stop-reason synthesis turns that into 'end_turn'.
    expect(result.stopReason).toBe('end_turn');
    expect(result.inputTokens).toBe(11);
  });
});
