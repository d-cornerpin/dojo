// ════════════════════════════════════════════════════════════════════════════════════════
// A MODEL STUCK REPEATING ITSELF IS CUT EARLY AND TREATED AS A FAILED ANSWER.
//
// `callWithRetryAndFallback` is the turn's one model call. When the answer it streams is one
// sentence over and over, the turn's own `onChunk` sink cuts it at once: the half-written bubble
// is retracted (the same pair `persist-assistant.ts` uses on a stop), nothing more is queued for
// speech on a live call, and the ladder reads the cut as a failed answer: the fixed model gets
// its one retry, the routed agent moves to its next model. A reply that was never streamed
// (a required reply) is read the same way once `callModel` hands the text back.
//
// The scripted `callModel` is the model: it streams its answer through the turn's `onChunk` in
// 60-character pieces and stops the moment the ladder aborts its signal. The rule that decides
// "is this a loop" is `v2/text-loop.ts`, tested on its own; here it is only the fact being read.
// ════════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

/** Every event the turn broadcast, in order. */
const sent = vi.hoisted(() => [] as Array<{ type: string; messageId?: string; content?: string; done?: boolean; message?: { content?: string } }>);
vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; messageId?: string; content?: string; done?: boolean; message?: { content?: string } }) => { sent.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

/** One entry per dial: the model dialled and the characters it pushed into the turn. */
const dials = vi.hoisted(() => [] as Array<{ modelId: string; delivered: number }>);
/** What the scripted model says for the next dials; the last entry repeats once the list runs out. */
const answers = vi.hoisted(() => [] as Array<{ text: string; endsOnAbort: 'throw' | 'handback'; stopReason?: string; toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }> }>);
vi.mock('../../../../model.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../model.js')>()),
  callModel: async (p: { modelId: string; abortSignal: AbortSignal; onChunk?: (chunk: string) => void }) => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    const dial = { modelId: p.modelId, delivered: 0 };
    dials.push(dial);
    try {
      for (let at = 0; at < answer.text.length; at += 60) {
        if (p.abortSignal.aborted) throw new Error('This operation was aborted');
        const piece = answer.text.slice(at, at + 60);
        if (p.onChunk) { p.onChunk(piece); dial.delivered += piece.length; }
      }
    } catch (err) {
      if (answer.endsOnAbort === 'throw') throw err;   // the transport hands the abort back as an error
    }
    return { content: answer.text, toolCalls: answer.toolCalls ?? [], inputTokens: 10, outputTokens: 3, stopReason: answer.stopReason ?? 'end_turn' };
  },
}));

/** The live call the streamed sentences are queued to; null means no call session. */
const spoken = vi.hoisted(() => ({ queued: [] as string[], dropped: 0 }));
const callSession: { current: { isEnded: () => boolean; queueAgentSay: (t: string) => void; dropQueuedSpeech: () => void } | null } = { current: null };
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => callSession.current }));

vi.mock('../../../../../credentials/secret-fields.js', () => ({
  noteDeclaredSecretsFromToolCalls: () => undefined,
  // The end-of-answer hand-over redacts each part on its way to the call; nothing is declared here.
  redactHandedCredentials: (_id: string, text: string) => text,
}));
vi.mock('../../../../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 0 }));

import { runMigrations } from '../../../../../db/migrations.js';
import { StreamingSpeechBuffer } from '../../../../../voice/text-sanitize.js';
import { initState, type AgentTurnState } from '../../../state.js';
import { callWithRetryAndFallback, type ModelCallInputs } from '../model-call.js';
import { recoverFromError } from '../../../recovery.js';
import { MODEL_TEXT_LOOP_ERROR } from '../../../text-loop.js';

const AGENT = 'courier';
const FIRST_MODEL = 'cloud-a';
const SECOND_MODEL = 'cloud-b';

/** Exactly 60 characters, the length the rule reads: the repeated sentence is the unit it looks for. */
const SENTENCE = `${'the model says the same thing '.repeat(2)}`;
const LOOP = SENTENCE.repeat(20);
const LIST = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} says something different from the one above it.`).join('\n');
const PLAIN = 'The answer is yes, and it is finished.';

const mockDb: { current: Database.Database | null } = { current: null };

beforeEach(() => {
  sent.length = 0;
  dials.length = 0;
  answers.length = 0;
  spoken.queued = [];
  spoken.dropped = 0;
  callSession.current = null;
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

/** Two models on one tier, so the router's fallback has somewhere to go. */
const seedTier = (): void => {
  const db = mockDb.current!;
  db.prepare(`INSERT INTO agents (id, name, status, model_id, created_at, updated_at) VALUES (?, ?, 'idle', 'auto', datetime('now'), datetime('now'))`).run(AGENT, 'Courier');
  db.prepare(`INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('cloud', 'Cloud', 'openai', 'http://localhost:8080/v1', 'api_key')`).run();
  const insertModel = db.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled, created_at, updated_at)
    VALUES (?, 'cloud', ?, ?, '["tools","text"]', 65536, 1, datetime('now'), datetime('now'))
  `);
  insertModel.run(FIRST_MODEL, FIRST_MODEL, FIRST_MODEL);
  insertModel.run(SECOND_MODEL, SECOND_MODEL, SECOND_MODEL);
  const insertTierModel = db.prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, ?)');
  insertTierModel.run('standard', FIRST_MODEL, 0);
  insertTierModel.run('standard', SECOND_MODEL, 1);
};

const stateFor = (isAutoRouted: boolean): AgentTurnState => initState({
  agentId: AGENT,
  contextWindow: 32_768,
  isAutoRouted,
  configuredModelId: isAutoRouted ? 'auto' : FIRST_MODEL,
  turnNumber: 1,
  triggeredByIMessage: false,
  triggeredByA2AReplyIntent: null,
  lastUserMessageContent: 'Is it done?',
  lastUserMessageId: 'msg-in',
  inboundChannel: null,
  inboundContext: null,
});

const inputs = (opts: { isAutoRouted?: boolean; onCall?: boolean; forceReply?: boolean; excludedModels?: string[]; routerTier?: string | null } = {}): ModelCallInputs => {
  const turnCtx = {
    phoneStreamBuffer: new StreamingSpeechBuffer(),
    phoneStreamFlushedAny: false,
    phoneStreamSaid: [],
    phoneStreamCallSid: opts.onCall ? 'CA-test' : null,
    forceReplyPending: opts.forceReply ?? false,
  } as unknown as ModelCallInputs['turnCtx'];
  return {
    agentId: AGENT,
    turnCtx,
    turnNumber: 1,
    messageId: 'msg-1',
    messages: [{ role: 'user', content: 'Is it done?' }] as ModelCallInputs['messages'],
    systemPrompt: 'You are a local model.',
    isAutoRouted: opts.isAutoRouted ?? false,
    isA2ATurn: false,
    excludedModels: opts.excludedModels ?? [],
    revertTriggerStampOnAbort: () => undefined,
    assembled: {} as ModelCallInputs['assembled'],
    routerTier: opts.routerTier ?? null,
    counterparty: { kind: 'user' } as ModelCallInputs['counterparty'],
    volatileFrom: 1,
    assemblyTurnContext: { latestUserSource: null },
  };
};

const retracts = (): number => sent.filter((e) => e.type === 'chat:retract' && e.messageId === 'msg-1').length;
/** What recovery left the agent to read on its next turn: every interagent notice it broadcast. */
const notes = (): string[] => sent.filter((e) => e.type === 'interagent:message').map((e) => e.message?.content ?? '');

describe('a model stuck repeating itself is cut early and tried again', () => {
  it('the repeated sentence is cut while it streams, well short of 600 characters, and the half bubble is retracted', async () => {
    answers.push({ text: LOOP, endsOnAbort: 'handback' });
    await expect(callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs())).rejects.toThrow(MODEL_TEXT_LOOP_ERROR);
    // Both dials were cut at the same early point, not run to the end of the loop.
    expect(dials.map((d) => d.delivered)).toEqual([300, 300]);
    expect(retracts()).toBe(2);   // one per cut answer
  });

  it('nothing more of a cut answer is shown after it is retracted', async () => {
    answers.push({ text: LOOP, endsOnAbort: 'handback' });
    await expect(callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs())).rejects.toThrow(MODEL_TEXT_LOOP_ERROR);
    // The piece that set off the cut must not reach the owner's chat after its own retraction.
    const lastRetract = sent.map((e) => e.type).lastIndexOf('chat:retract');
    expect(lastRetract, 'the answer was cut and retracted').toBeGreaterThanOrEqual(0);
    expect(sent.slice(lastRetract + 1).some((e) => e.type === 'chat:chunk' && e.done === false)).toBe(false);
  });

  it('the fixed model gets exactly one more attempt, and a normal second answer goes through', async () => {
    answers.push({ text: LOOP, endsOnAbort: 'handback' }, { text: PLAIN, endsOnAbort: 'handback' });
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs());
    expect(out.abandoned).toBeUndefined();
    expect(dials.map((d) => d.modelId)).toEqual([FIRST_MODEL, FIRST_MODEL]);
    expect(out.abandoned === undefined && out.result.content).toBe(PLAIN);
    expect(out.abandoned === undefined && out.state.outputTokensEscalated).toBe(0);
  });

  it('an abort that comes back as a throw is still read as the loop', async () => {
    answers.push({ text: LOOP, endsOnAbort: 'throw' }, { text: PLAIN, endsOnAbort: 'handback' });
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs());
    expect(out.abandoned).toBeUndefined();
    expect(dials).toHaveLength(2);
    expect(out.abandoned === undefined && out.result.content).toBe(PLAIN);
  });

  it('the routed agent moves to its next model', async () => {
    seedTier();
    answers.push({ text: LOOP, endsOnAbort: 'handback' }, { text: PLAIN, endsOnAbort: 'handback' });
    const out = await callWithRetryAndFallback(
      stateFor(true), FIRST_MODEL,
      inputs({ isAutoRouted: true, routerTier: 'standard', excludedModels: [FIRST_MODEL] }),
    );
    expect(out.abandoned).toBeUndefined();
    expect(dials.map((d) => d.modelId)).toEqual([FIRST_MODEL, SECOND_MODEL]);
    expect(out.abandoned === undefined && out.result.content).toBe(PLAIN);
    expect(out.abandoned === undefined && out.state.outputTokensEscalated).toBe(0);
  });

  it('a looped reply that was never streamed is caught once the call hands the text back', async () => {
    answers.push({ text: LOOP, endsOnAbort: 'handback' }, { text: PLAIN, endsOnAbort: 'handback' });
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs({ forceReply: true }));
    expect(out.abandoned).toBeUndefined();
    expect(dials[0]?.delivered, 'a required reply is not streamed').toBe(0);
    expect(dials).toHaveLength(2);
    expect(out.abandoned === undefined && out.result.content).toBe(PLAIN);
    expect(retracts(), 'nothing was streamed, so there is no bubble to retract').toBe(0);
  });

  it('a loop inside a tool call argument of a reply cut at the cap is a failed answer, and the room is not doubled', async () => {
    answers.push(
      { text: '', endsOnAbort: 'handback', stopReason: 'max_tokens', toolCalls: [{ id: 'tc-1', name: 'write_file', arguments: { content: SENTENCE.repeat(8) } }] },
      { text: PLAIN, endsOnAbort: 'handback' },
    );
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs());
    expect(out.abandoned).toBeUndefined();
    expect(dials.map((d) => d.modelId)).toEqual([FIRST_MODEL, FIRST_MODEL]);
    expect(out.abandoned === undefined && out.result.content).toBe(PLAIN);
    expect(out.abandoned === undefined && out.state.outputTokensEscalated).toBe(0);
  });

  it('a tool call argument that is a loop, on a reply that was not cut at the cap, is accepted as it is', async () => {
    answers.push({ text: '', endsOnAbort: 'handback', toolCalls: [{ id: 'tc-1', name: 'write_file', arguments: { content: SENTENCE.repeat(8) } }] });
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs());
    expect(out.abandoned).toBeUndefined();
    expect(dials).toHaveLength(1);
    expect(out.abandoned === undefined && out.result.content).toBe('');
  });

  it('a long tool call argument of different lines is not a loop even when the reply was cut at the cap', async () => {
    answers.push({ text: '', endsOnAbort: 'handback', stopReason: 'max_tokens', toolCalls: [{ id: 'tc-1', name: 'write_file', arguments: { content: LIST } }] });
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs());
    expect(out.abandoned).toBeUndefined();
    expect(dials).toHaveLength(1);
    expect(out.abandoned === undefined && out.result.content).toBe('');
  });

  it('a streamed answer that only the check after the call finds looped is retracted too', async () => {
    const late = `Here is what I found for you: ${SENTENCE.repeat(5)}`;
    expect(late).toHaveLength(330);
    answers.push({ text: late, endsOnAbort: 'handback' }, { text: PLAIN, endsOnAbort: 'handback' });
    const out = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs());
    expect(dials).toHaveLength(2);
    expect(dials[0]?.delivered).toBe(330);
    expect(out.abandoned === undefined && out.result.content).toBe(PLAIN);
    expect(retracts()).toBe(1);
  });

  it('once every attempt has failed the agent is told its answer repeated itself', async () => {
    seedTier();
    answers.push({ text: LOOP, endsOnAbort: 'handback' });
    const err = await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs()).catch((e: unknown) => e);
    await recoverFromError(stateFor(false), err, { isUserFacingTurn: false });
    expect(notes().some((n) => n.includes('Your last answer repeated the same words over and over and was cut off; none of it was sent. Answer again in your own words and keep it short; if the answer must be long, write it to a file and send the path.'))).toBe(true);
  });

  it('on a live call the sentences still waiting to be spoken are dropped', async () => {
    answers.push({ text: LOOP, endsOnAbort: 'handback' }, { text: PLAIN, endsOnAbort: 'handback' });
    callSession.current = { isEnded: () => false, queueAgentSay: (t) => { spoken.queued.push(t); }, dropQueuedSpeech: () => { spoken.dropped += 1; } };
    await callWithRetryAndFallback(stateFor(false), FIRST_MODEL, inputs({ onCall: true }));
    // The cut reaches the call session through a dynamic import, so the drop lands on a later turn of the
    // event loop; the sentences the retry queues are not dropped with it.
    await vi.waitFor(() => expect(spoken.dropped).toBe(1));
  });
});
