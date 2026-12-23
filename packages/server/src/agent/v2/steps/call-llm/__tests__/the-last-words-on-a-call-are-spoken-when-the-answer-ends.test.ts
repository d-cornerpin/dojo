// ════════════════════════════════════════════════════════════════════════════════════════
// THE LAST WORDS ON A CALL ARE SPOKEN WHEN THE ANSWER ENDS.
//
// A short answer like "It is three o'clock." is nothing but the piece past the last cut: the
// streaming buffer keeps text whose sentence end has no space after it, and until now that
// piece waited in `turnCtx.phoneStreamBuffer` for the turn's end, behind the small decision
// model's reply checks. Dashboard voice speaks the last piece the moment the model stops; on
// a call the rest of the buffer (or, when nothing was streamed, the answer's own text) must
// be handed to the call when the answer ends. Harness: the phone-buffer one (stub SSE server,
// mocked call session); each case reads what the call was handed after the call.
// ════════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The platform resolves `~/.dojo` in exactly one place — `src/home.ts` — so that is
// what a test redirects. Computed inside the factory, which runs before this module's
// own bindings initialise.
vi.mock('../../../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-last-words-call');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

// The live call the answer parts are queued to; null means no call session.
const spoken: string[] = [];
const callSession: { current: { isEnded: () => boolean; queueAgentSay: (t: string) => unknown; getSpeechGeneration: () => number } | null } = { current: null };
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => callSession.current }));

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-last-words-call', 'dojo.db'),
  };
});

vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: () => {},
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { clearSecretsCache } from '../../../../../config/loader.js';
import { clearClientCache } from '../../../../model.js';
import { StreamingSpeechBuffer } from '../../../../../voice/text-sanitize.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import type { AgentTurnState } from '../../../../v2/state.js';

vi.setConfig({ testTimeout: 30_000 });

const FAKE_HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-last-words-call');

// No space after the full stop, so no clause boundary: the whole answer stays past the last cut.
const ANSWER = "It is three o'clock.";
const NO_REPLY = '[no-reply]';
const EMOJI_LAST = 'I will look at the whole folder for you now! 🎉';

// ── The stub: one server, the openai-compatible wire ──
type Behaviour = 'short-answer' | 'only-no-reply' | 'emoji-last';
const script: { openai: Behaviour[] } = { openai: [] };
const requests = { openai: 0 };

const take = (): Behaviour => (script.openai.length > 1 ? (script.openai.shift() as Behaviour) : (script.openai[0] ?? 'short-answer'));

let server: http.Server;
let openaiBase = '';

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
const oaChunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
  sse({
    id: 'chatcmpl-lastwords', object: 'chat.completion.chunk', created: 0, model: 'local-ds4',
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

const serveOpenAI = (res: http.ServerResponse, mode: Behaviour): void => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write(oaChunk({ role: 'assistant', content: mode === 'only-no-reply' ? NO_REPLY : mode === 'emoji-last' ? EMOJI_LAST : ANSWER }));
  res.write(oaChunk({}, 'stop'));
  res.end('data: [DONE]\n\n');
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (url.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'local-ds4', object: 'model' }] }));
      return;
    }
    req.on('data', () => {});
    req.on('end', () => {
      if (url.startsWith('/v1/chat/completions')) {
        requests.openai += 1;
        serveOpenAI(res, take());
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
      }
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  openaiBase = `http://127.0.0.1:${port}/v1`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>(r => server.close(() => r()));
});

/** An openai-compatible provider + model + agent. */
const seedOpenAI = (): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('local', 'Local DS4', 'openai-compatible', ?, 'none', NULL, NULL, 1, datetime('now'), datetime('now'))
  `).run(openaiBase);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-local', 'local', 'Local DS4', 'local-ds4', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('courier', 'Courier', 'm-local', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

beforeEach(() => {
  fs.rmSync(path.join(FAKE_HOME, '.dojo', 'secrets.yaml'), { force: true });
  clearSecretsCache();
  clearClientCache();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  script.openai = ['short-answer'];
  requests.openai = 0;
  spoken.length = 0;
  callSession.current = { isEnded: () => false, queueAgentSay: (t) => { spoken.push(t); }, getSpeechGeneration: () => 0 };
});

afterEach(() => {
  callSession.current = null;
  mockDb.current?.close();
  mockDb.current = null;
});

// ════════════════════════════════════════════════════════════════════════════════════════
// THE TURN'S END HANDS THE REST OVER, NOT THE FINALIZE STEP BEHIND THE REPLY CHECKS.
//
// `phoneStreamCallSid` is set so the phone sink is live; the mocked session records every
// part it is handed. The queue is asynchronous, so a case awaits the turn's `phoneStreamSaid`
// promises before reading what the call heard.
// ════════════════════════════════════════════════════════════════════════════════════════
describe('the last words on a call are spoken when the answer ends', () => {
  interface ReadableCtx {
    phoneStreamBuffer: StreamingSpeechBuffer;
    phoneStreamFlushedAny: boolean;
    phoneStreamSaid: Promise<boolean>[];
  }

  const inputs = (phoneStreamCallSid: string | null = 'CA-test', over: Record<string, unknown> = {}): ModelCallInputs => {
    const turnCtx = {
      phoneStreamBuffer: new StreamingSpeechBuffer(),
      phoneStreamFlushedAny: false,
      phoneStreamSaid: [],
      phoneStreamCallSid,
      ...over,
    } as unknown as ModelCallInputs['turnCtx'];
    return {
      agentId: 'courier',
      turnCtx,
      turnNumber: 1,
      messageId: 'msg-1',
      messages: [{ role: 'user', content: 'What time is it?' }],
      systemPrompt: 'You are a local model.',
      isAutoRouted: false,
      isA2ATurn: false,
      excludedModels: [],
      revertTriggerStampOnAbort: () => {},
      assembled: {} as unknown as ModelCallInputs['assembled'],
      routerTier: null,
      counterparty: { kind: 'user' } as unknown as ModelCallInputs['counterparty'],
    };
  };

  const run = async (i: ModelCallInputs): Promise<ReadableCtx> => {
    const outcome = await callWithRetryAndFallback({ modelId: 'm-local' } as unknown as AgentTurnState, 'm-local', i);
    expect(outcome.abandoned).toBeUndefined();
    const t = i.turnCtx as unknown as ReadableCtx;
    await Promise.all(t.phoneStreamSaid); // the queue is asynchronous: read the call once the handovers came to
    return t;
  };

  it('a short answer is handed to the call whole, once, when the answer ends', async () => {
    seedOpenAI();
    const t = await run(inputs());
    // Before the change this piece waited in the buffer for the turn's end, behind the reply
    // checks, and nothing had reached the call yet when the answer ended.
    expect(spoken).toEqual([ANSWER]);
    expect(t.phoneStreamFlushedAny).toBe(true);
    expect(t.phoneStreamBuffer.takeRaw()).toBe(''); // and nothing is left for finalize to speak
  });

  it('a turn that ends with only [no-reply] hands nothing over and leaves the latch as it was', async () => {
    script.openai = ['only-no-reply'];
    seedOpenAI();
    const t = await run(inputs());
    expect(spoken).toEqual([]);
    expect(t.phoneStreamFlushedAny).toBe(false); // so finalize still says nothing
  });

  it('CONTROL: without a call nothing is handed over', async () => {
    seedOpenAI();
    const t = await run(inputs(null));
    expect(spoken).toEqual([]);
    expect(t.phoneStreamFlushedAny).toBe(false);
  });

  it('a required reply is handed over too, when an earlier round already spoke on the call', async () => {
    seedOpenAI();
    // A required reply is never streamed, so its text is the answer itself, not the buffer.
    const t = await run(inputs('CA-test', { forceReplyPending: true, phoneStreamFlushedAny: true }));
    expect(spoken).toEqual([ANSWER]); // once, not replayed by finalize on top of the earlier round's speech
  });

  it('an emoji after a sentence came to what the sentence came to', async () => {
    script.openai = ['emoji-last'];
    seedOpenAI();
    for (const heard of [true, false]) {
      callSession.current = { isEnded: () => false, queueAgentSay: async (t) => heard && t !== '🎉', getSpeechGeneration: () => 0 };
      const said = await Promise.all((await run(inputs())).phoneStreamSaid);
      expect(said.filter(Boolean).join(' ')).toBe(heard ? EMOJI_LAST : '');
    }
  });
});
