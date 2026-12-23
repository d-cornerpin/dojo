// ════════════════════════════════════════════════════════════════════════════════════════
// AN ANSWER THE CALLER CUTS OFF STAYS SILENT TO ITS END.
//
// With Voice interruption on, a caller who talks over the agent hushes the whole answer, not
// just the words already queued: the parts the model is still writing when the caller spoke
// never reach the voice, while the chat keeps them and the next answer is spoken normally. A
// caller who talks while the voice is still shaping the first words hushes even that part.
// These cases run the real CallSession and the real streaming hand-over of
// `callWithRetryAndFallback` over a stub model server whose second half waits for the test.
// ════════════════════════════════════════════════════════════════════════════════════════
const sent = vi.hoisted((): string[] => []);
const tts = vi.hoisted((): {
  asked: string[];
  gate: Promise<void> | null;
  openGate: (() => void) | null;
  hold: () => void;
  release: () => void;
} => {
  const t = {
    asked: [] as string[],
    gate: null as Promise<void> | null,
    openGate: null as (() => void) | null,
    hold(): void {
      let open!: () => void;
      t.gate = new Promise<void>((r) => { open = r; });
      t.openGate = open;
    },
    release(): void {
      t.openGate?.();
      t.openGate = null;
      t.gate = null;
    },
  };
  return t;
});

import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The platform resolves `~/.dojo` in exactly one place, `src/home.ts`, so that is what this test
// redirects. Computed inside the factory, which runs before this module's bindings initialise.
vi.mock('../../../../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../../../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-call-answer-hush');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-call-answer-hush', 'dojo.db'),
  };
});

vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: () => {},
  stampPersistedRow: (e: unknown) => e,
}));

// What the call leans on, mocked the way the barge-in call tests mock it: the voice answers and
// records what it was asked to speak, the speech model stays silent, the agent runtime and the
// voice grant never enter. The call session itself is the real one.
vi.mock('../../../../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: async () => ({ text: '' }),
  DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: (key: string) => ({ kind: 'whisper' as const, size: key }),
}));
vi.mock('../../../../../twilio/tts-bridge.js', () => ({
  synthesizeForTwilio: async (text: string) => {
    tts.asked.push(text);
    await tts.gate;
    return { pcm: new Float32Array(8000), sampleRate: 8000 };   // one second of audio
  },
}));
vi.mock('../../../../../twilio/auth.js', () => ({ getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 30 }) }));
vi.mock('../../../../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});
vi.mock('../../../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
// Only the voice grant is forced on: the call checks it per sentence, and the tool surface reads
// the rest of this module for real while the model is called, against the test DB below.
vi.mock('../../../../access/read.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../access/read.js')>();
  return { ...actual, mayUseChannel: () => true };
});
vi.mock('../../../../../memory/conversations.js', () => ({ resolveOrCreateConversation: vi.fn() }));
vi.mock('../../../../../services/channel-safe-senders.js', () => ({ getTwilioVoiceSafeCallers: vi.fn() }));
vi.mock('../../../../../services/imessage-bridge.js', () => ({ addressesMatch: vi.fn() }));
vi.mock('../../../../../tools/inbound-fences.js', () => ({
  callUtteranceText: vi.fn((_n: unknown, _d: unknown, text: string) => text),
}));
vi.mock('../../../inbound-channel.js', () => ({ recordInboundMeta: vi.fn() }));
vi.mock('../../../../../work/ask-title.js', () => ({
  insertInboundMessageIfAbsent: vi.fn(),
  revetOpenAskTitles: vi.fn(),
}));
vi.mock('../../../outbound.js', () => ({ recordAtDoor: vi.fn(), recordedId: vi.fn(), recordHeld: vi.fn() }));

import { runMigrations } from '../../../../../db/migrations.js';
import { clearSecretsCache } from '../../../../../config/loader.js';
import { clearClientCache } from '../../../../model.js';
import { StreamingSpeechBuffer } from '../../../../../voice/text-sanitize.js';
import { CallSession, registerCallSession, endCallSession } from '../../../../../twilio/call-session.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import type { AgentTurnState } from '../../../state.js';

// Real sockets and a real paced call: a case holds the model's second half open until it releases it.
vi.setConfig({ testTimeout: 30_000 });

const FAKE_HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-call-answer-hush');

// One sentence whose comma lands past the 30-char clause floor; the second half waits on the gate.
const FIRST_CLAUSE = 'The garden needs about forty bags of soil this spring';
const REST_CLAUSE = 'and the mulch can wait until April.';
const OPEN_ANSWER = `${FIRST_CLAUSE}, ${REST_CLAUSE}`;

// Several clauses deep: comma breaks, a sentence end and a pre-conjunction break in one answer.
const PLAN_HEAD = 'I checked both stores this morning, ';
const PLAN_TAIL = 'the one on Fifth has the tiles you liked, and the other one only has plain grey ones. I would order from Fifth today so they arrive by Friday before the kids get home.';
const PLAN_ANSWER = PLAN_HEAD + PLAN_TAIL;

const CALL_SID = 'CA-cut';

// ── The stub: one server, the openai wire ──
type Behaviour = 'first-clause-then-hold' | 'many-clauses';
const script: { openai: Behaviour[] } = { openai: [] };
/** Sockets deliberately left hanging; destroyed in afterAll so the server can close. */
const stalled: http.ServerResponse[] = [];
/** Opens the held stream; set while a 'first-clause-then-hold' answer is mid-flight. */
let releaseHold: (() => void) | null = null;

const take = (): Behaviour => {
  const q = script.openai;
  return q.length > 1 ? (q.shift() as Behaviour) : (q[0] ?? 'many-clauses');
};

let server: http.Server;
let openaiBase = '';

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
const oaChunk = (delta: Record<string, unknown>, finish: string | null = null): string =>
  sse({
    id: 'chatcmpl-answer-hush', object: 'chat.completion.chunk', created: 0, model: 'local-ds4',
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

const finishAndClose = (res: http.ServerResponse): void => {
  res.write(oaChunk({}, 'stop'));
  res.end('data: [DONE]\n\n');
};

const serveOpenAI = (res: http.ServerResponse, mode: Behaviour): void => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  if (mode === 'first-clause-then-hold') {
    // The first clause ends at a comma past the clause floor; the rest waits for the test to open the gate.
    res.write(oaChunk({ role: 'assistant', content: `${FIRST_CLAUSE}, ` }));
    stalled.push(res);
    releaseHold = () => {
      releaseHold = null;
      const i = stalled.indexOf(res);
      if (i >= 0) stalled.splice(i, 1);
      res.write(oaChunk({ content: `${REST_CLAUSE} ` }));
      finishAndClose(res);
    };
    return;
  }
  res.write(oaChunk({ role: 'assistant', content: PLAN_HEAD }));
  res.write(oaChunk({ content: `${PLAN_TAIL} ` }));
  finishAndClose(res);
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
      if (url.startsWith('/v1/chat/completions')) serveOpenAI(res, take());
      else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
      }
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  openaiBase = `http://127.0.0.1:${port}/v1`;
  process.env.ANTHROPIC_BASE_URL = '';
});

afterAll(async () => {
  delete process.env.ANTHROPIC_BASE_URL;
  for (const res of stalled) { try { res.destroy(); } catch { /* already gone */ } }
  server.closeAllConnections?.();
  await new Promise<void>(r => server.close(() => r()));
});

/** An openai-compatible provider + model + agent, with the patience it declares. */
const seedOpenAI = (firstChunkMs: number | null, idleMs: number | null): void => {
  const db = mockDb.current!;
  db.prepare(`
    INSERT INTO providers (id, name, type, base_url, auth_type, first_chunk_timeout_ms, stream_idle_timeout_ms, is_validated, created_at, updated_at)
    VALUES ('local', 'Local DS4', 'openai-compatible', ?, 'none', ?, ?, 1, datetime('now'), datetime('now'))
  `).run(openaiBase, firstChunkMs, idleMs);
  db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled, created_at, updated_at)
    VALUES ('m-local', 'local', 'Local DS4', 'local-ds4', '["text","tools"]', 32768, 4096, 1, datetime('now'), datetime('now'))
  `).run();
  db.prepare(`
    INSERT INTO agents (id, name, model_id, status, config, created_at, updated_at)
    VALUES ('courier', 'Courier', 'm-local', 'idle', '{}', datetime('now'), datetime('now'))
  `).run();
};

/** The Voice interruption setting, saved as a user saves it: a row in the config table. */
const voiceSetting = (value: string): void => {
  mockDb.current!
    .prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('voice.barge_in_enabled', value);
};

let session: CallSession;

beforeEach(() => {
  fs.rmSync(path.join(FAKE_HOME, '.dojo', 'secrets.yaml'), { force: true });
  clearSecretsCache();
  clearClientCache();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  seedOpenAI(6_000, 8_000);
  voiceSetting('true');
  script.openai = ['first-clause-then-hold'];
  sent.length = 0;
  tts.asked.length = 0;
  tts.release();
  const s = new CallSession({
    callSid: CALL_SID, streamSid: 'MZ7', direction: 'outbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: (m: string) => { sent.push(m); },
  });
  registerCallSession(s);
  s.start();
  session = s;
});

afterEach(() => {
  releaseHold?.();
  releaseHold = null;
  tts.release();
  endCallSession(CALL_SID, 'completed');
  mockDb.current?.close();
  mockDb.current = null;
});

const loud = Buffer.alloc(160, 0x00).toString('base64');   // mu-law 0x00 is a full-scale sample

const frames = async (s: CallSession, b64: string, n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await s.frame(b64);
};
const mediaFrames = (): number => sent.filter((m) => JSON.parse(m).event === 'media').length;
const transcript = (s: CallSession): Array<{ speaker: string; text: string }> =>
  (s as unknown as { transcript: Array<{ speaker: string; text: string }> }).transcript;

/** 240 ms of the caller's voice over the agent: confirmed speech, and once a barge-in. */
const callerTalksOver = async (s: CallSession): Promise<void> => frames(s, loud, 12);

const inputs = (): ModelCallInputs => {
  const turnCtx = { phoneStreamBuffer: new StreamingSpeechBuffer(), phoneStreamFlushedAny: false, phoneStreamSaid: [], phoneStreamCallSid: CALL_SID } as unknown as ModelCallInputs['turnCtx'];
  return {
    agentId: 'courier',
    turnCtx,
    turnNumber: 1,
    messageId: 'msg-1',
    messages: [{ role: 'user', content: 'Is it done?' }],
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

const startAnswer = (t: ModelCallInputs): Promise<Awaited<ReturnType<typeof callWithRetryAndFallback>>> =>
  callWithRetryAndFallback({ modelId: 'm-local' } as unknown as AgentTurnState, 'm-local', t);

/** The first clause is on the wire, so the agent is audibly talking when the caller cuts in. */
const waitSpeakingOnTheWire = async (): Promise<void> => {
  await vi.waitFor(() => expect(mediaFrames()).toBeGreaterThanOrEqual(1), { timeout: 5_000 });
};

const wholeAnswerShown = (outcome: Awaited<ReturnType<typeof callWithRetryAndFallback>>, answer: string): void => {
  expect(outcome.abandoned === undefined && (outcome.result.content ?? '').trim()).toBe(answer);
};

describe('an answer the caller interrupts stays silent on the call', () => {
  it('the caller who talks over the first clause stops the rest of the answer from ever being spoken', async () => {
    const t = inputs();
    const call = startAnswer(t);
    await waitSpeakingOnTheWire();
    await callerTalksOver(session);
    expect(transcript(session).some((e) => e.speaker === 'agent' && e.text.includes('not heard'))).toBe(true);
    releaseHold?.();
    const outcome = await call;
    await Promise.all(t.turnCtx.phoneStreamSaid);
    // The words written after the interruption were never handed to the voice again.
    expect(tts.asked).toEqual([`${FIRST_CLAUSE},`]);
    // The chat still keeps the whole answer: the model ran to its end, unbothered.
    wholeAnswerShown(outcome, OPEN_ANSWER);
  });

  it('the next answer in the same call is spoken whole', async () => {
    script.openai = ['first-clause-then-hold', 'many-clauses'];
    const t1 = inputs();
    const call1 = startAnswer(t1);
    await waitSpeakingOnTheWire();
    await callerTalksOver(session);
    releaseHold?.();
    await call1;
    await Promise.all(t1.turnCtx.phoneStreamSaid);
    expect(tts.asked).toEqual([`${FIRST_CLAUSE},`]);

    const t2 = inputs();
    const outcome2 = await startAnswer(t2);
    const said2 = await Promise.all(t2.turnCtx.phoneStreamSaid);
    wholeAnswerShown(outcome2, PLAN_ANSWER);
    expect(said2.filter(Boolean)).toHaveLength(5);
    expect(tts.asked.slice(1)).toEqual([
      'I checked both stores this morning,',
      'the one on Fifth has the tiles you liked,',
      'and the other one only has plain grey ones.',
      'I would order from Fifth today',
      'so they arrive by Friday before the kids get home.',
    ]);
  });

  it('a caller who talks while the voice still shapes the first words leaves no sound of that answer on the line', async () => {
    tts.hold();
    const t = inputs();
    const call = startAnswer(t);
    // The voice was asked for the first clause and has not come back yet; nothing has been played.
    await vi.waitFor(() => expect(tts.asked).toEqual([`${FIRST_CLAUSE},`]), { timeout: 5_000 });
    await callerTalksOver(session);
    tts.release();
    releaseHold?.();
    const outcome = await call;
    await Promise.all(t.turnCtx.phoneStreamSaid);
    expect(mediaFrames()).toBe(0);
    wholeAnswerShown(outcome, OPEN_ANSWER);
  });

  it('with Voice interruption off the caller is heard after the agent: every part is spoken', async () => {
    voiceSetting('false');
    const t = inputs();
    const call = startAnswer(t);
    await waitSpeakingOnTheWire();
    await callerTalksOver(session);
    releaseHold?.();
    await call;
    await Promise.all(t.turnCtx.phoneStreamSaid);
    expect(tts.asked).toEqual([`${FIRST_CLAUSE},`, REST_CLAUSE]);
  });
});
