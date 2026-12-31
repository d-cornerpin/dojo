// One thought said with pauses, or typed in several quick messages: the pieces that come before the turn's first model
// call are read and answered together, and spoken ones stand in the chat as one message; one that comes after that call
// has begun gets a turn of its own.
// Through the real voice socket, chat route, text-message intake, runtime, reply sender and settlement; the models, the
// recogniser, the detector and the Messages program are stand-ins.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

let n = 0;
let PIECES: string[] = [];   // new words for every test, so an earlier one's never count
const heard: string[] = [];
const judgedWords: string[] = [];
let whileJudging: (() => Promise<void>) | null = null;   // a typed turn waits for this judgment, a spoken one does not
let whileGettingReady: (() => Promise<void>) | null = null;   // before the agent begins to read, whatever the door
let whileAnswering: (() => Promise<void>) | null = null;
let isWork = (_words: string): boolean => false;
const calls: string[] = [];
let messagesWorks = true;
let toolCalls: object[] = [];   // what the next model call asks for

vi.mock('../../services/imessage-run.js', async (orig) => ({
  ...(await orig<object>()), getImsgPath: () => '/x/imsg',
  runMessagesProgram: async () => { if (!messagesWorks) throw new Error('Messages is closed'); return ''; },
}));
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', () => ({ isHumeConfigured: () => false, HumeStreamSession: class {} }));
vi.mock('../tts-service.js', async (orig) => ({
  ...(await orig<object>()), loadPhonon: async () => ({}),
  async* synthesizeClauseStream(queue: AsyncIterable<string>) { for await (const text of queue) yield { text, pcm: new Float32Array(4), sampleRate: 24000 }; },
}));
vi.mock('../stt-service.js', async (orig) => ({
  ...(await orig<object>()), ensureSttReady: async () => {}, transcribeBuffer: async () => ({ text: heard.shift() ?? '', durationMs: 1 }),
}));
vi.mock('../smart-turn.js', () => ({ predictTurnComplete: async () => 0.95, TURN_COMPLETE_THRESHOLD: 0.8, warmUpSmartTurn: async () => {} }));
vi.mock('../../memory/embeddings.js', async (orig) => ({ ...(await orig<object>()), queueEmbedding: () => {}, refreshEmbedding: () => {}, generateEmbedding: async () => new Float32Array([1, 0, 0, 0]) }));
vi.mock('../../agent/decision-provider.js', async (orig) => ({ ...(await orig<object>()), getDecisionProvider: () => ({ baseUrl: 'http://127.0.0.1:9', model: 'stand-in', modelId: 'm-decide', providerId: 'p' }) }));
vi.mock('../../agent/decide.js', async (orig) => ({
  ...(await orig<object>()),
  decide: async (state: { message?: string }, questions: Record<string, unknown>) => {
    const inbound = 'needs_several_steps' in questions;
    if (inbound) {
      judgedWords.push(state.message ?? '');
      const arrive = whileJudging; whileJudging = null;
      await arrive?.();
    }
    const yes = (k: string): boolean => k === 'answered' || (k === 'needs_several_steps' && isWork(state.message ?? ''));
    return Object.fromEntries(Object.keys(questions).map((k) => [k, { type: 'noul', noul: yes(k) ? 1 : 0 }]));
  },
}));
vi.mock('../../agent/v2/steps/pre-call-gates/context-gates.js', async (orig) => {
  const real = await orig<typeof import('../../agent/v2/steps/pre-call-gates/context-gates.js')>();
  return { ...real, runContextGates: async (...a: Parameters<typeof real.runContextGates>) => {
    const arrive = whileGettingReady; whileGettingReady = null;
    await arrive?.();
    return real.runContextGates(...a);
  } };
});
vi.mock('../../agent/model.js', async (orig) => ({
  ...(await orig<object>()),
  callModel: async (p: { purpose?: string; messages: unknown[]; onChunk?: (c: string) => void }) => {
    const base = { inputTokens: 1, outputTokens: 1, toolCalls: [], stopReason: 'end_turn' };
    if (p.purpose !== 'agent_turn') return { ...base, content: '' };
    calls.push(JSON.stringify(p.messages));
    const arrive = whileAnswering; whileAnswering = null;
    await arrive?.();
    const content = `Sounds good, number ${calls.length}.`;
    p.onChunk?.(content);
    return { ...base, content, toolCalls: toolCalls.splice(0) };
  },
}));

const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');
const jwt = (await import('jsonwebtoken')).default;
const { getJwtSecret } = await import('../../config/loader.js');
const { verifyAndOpenVoiceSession, handleVoiceMessage, closeVoiceSession } = await import('../voice-ws.js');
const { chatRouter } = await import('../../gateway/routes/chat.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { getAgentRuntime, stopByOwner } = await import('../../agent/runtime.js');
const { onBroadcast } = await import('../../gateway/ws.js');
const { processInboundIMessage } = await import('../../services/imessage-inbound.js');
const { deliverDueReplies } = await import('../../agent/v2/channel-sender.js');
await import('../../agent/decision-ask.js');   // installed at boot
const { activeRuns, pendingWakeups } = await import('../../agent/shared-state.js');

const ws = { send: () => {}, close: () => {}, readyState: 1 };
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const control = (type: string): Promise<void> => handleVoiceMessage(ws as never, JSON.stringify({ type }));
async function speak(text: string): Promise<void> {
  await wait(300);   // two ends of speech closer together count as one
  heard.push(text);
  await control('utterance_start');
  await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
  await control('utterance_end');
}
async function type(content: string, attachments?: object[]): Promise<void> {
  const r = await chatRouter.request(`/${box.MAIN}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content, attachments }) });
  expect(r.status).toBe(200);
}
const SENDER = '+12025550198';
const storeText = (t: string): Promise<unknown> => processInboundIMessage({ sender: SENDER, cleanedText: t, advanceRowId: null, wakeAgent: true, externalMessageId: t });
async function text(t: string): Promise<void> {
  await storeText(t);
  void getAgentRuntime().handleMessage(box.MAIN, '');
}
/** Until nothing has run or waited for longer than the queued wake (0.5 s) and the owed clock (1 s) take. */
async function quiet(): Promise<void> {
  for (let since = Date.now(); Date.now() - since < 1_700; await wait(25)) if (activeRuns.size > 0 || pendingWakeups.size > 0) since = Date.now();
}
let from = { seq: 0, turn: 0 };
const all = (sql: string, ...args: unknown[]): unknown[] => box.db().prepare(sql).pluck().all(...args);
const turns = (): unknown[] => all('SELECT m.content FROM turns t LEFT JOIN messages m ON m.id = t.root_id WHERE t.turn_number > ? ORDER BY t.turn_number', from.turn);
const requests = (): unknown[] => all("SELECT w.state FROM work w JOIN messages m ON m.id = w.root_id WHERE w.kind = 'ask' AND m.seq > ? ORDER BY m.seq", from.seq);
const replies = (): unknown[] => all("SELECT outcome FROM deliveries WHERE turn_number > ? AND channel = 'imessage' ORDER BY rowid", from.turn);
const said = (): unknown[] => all("SELECT content FROM messages WHERE seq > ? AND role <> 'user' ORDER BY seq", from.seq).filter((c) => /Sounds good|stopped trying/.test(String(c)));

beforeAll(() => {
  box.openBox();
  box.db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  box.db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'm', 'm', '["tools","vision"]', 200000, 1)`).run();
  box.db().prepare("UPDATE agents SET model_id = 'm' WHERE id = ?").run(box.MAIN);
  const setting = box.db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  setting.run('imessage_enabled', 'true');
  setting.run('imessage_approved_senders', JSON.stringify([{ address: SENDER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
  verifyAndOpenVoiceSession(ws as never, jwt.sign({ userId: 'u1' }, getJwtSecret()), box.MAIN);
});
afterAll(() => { closeVoiceSession(ws as never); box.closeBox(); });
beforeEach(() => {
  n += 1; PIECES = [`I want to repaint shed ${n}.`, `the green one, ${n}.`, `and then fence ${n}.`];
  calls.length = 0; judgedWords.length = 0;
  whileJudging = whileGettingReady = whileAnswering = null; isWork = () => false; messagesWorks = true;
  from = { seq: Number(all('SELECT COALESCE(MAX(seq), 0) FROM messages')[0]), turn: Number(all('SELECT COALESCE(MAX(turn_number), 0) FROM turns')[0]) };
});

/** What the chat lists of this test's pieces, oldest first. */
const shown = async (): Promise<string[]> => {
  const { data } = await (await chatRouter.request(`/${box.MAIN}/messages?limit=200`)).json() as { data: Array<{ role: string; content: string }> };
  return data.filter((m) => m.role === 'user' && PIECES.some((p) => m.content.includes(p))).map((m) => m.content);
};

/** A request left for the owed clock is served by a turn after `quiet`. */
const settled = async (states: string[]): Promise<void> => { await vi.waitFor(() => expect(requests()).toEqual(states), { timeout: 10_000 }); await quiet(); };

describe('a spoken thought with two pauses', () => {
  const goesOnAfter = async (): Promise<void> => {
    whileGettingReady = async () => { await speak(PIECES[1]); await speak(PIECES[2]); };
    await speak(PIECES[0]);
  };
  const goesOnBefore = async (): Promise<void> => {
    const ends: Array<Promise<void>> = [];
    for (const p of PIECES) {
      await wait(300);
      heard.push(p);
      await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
      ends.push(control('utterance_end'));
      if (p !== PIECES[2]) await control('utterance_start');
    }
    await Promise.all(ends);
  };

  it.each([['after', goesOnAfter], ['before', goesOnBefore]])('is one message with one answer when the person goes on %s each piece is stored', async (_when, say) => {
    await say();
    await quiet();
    expect(await shown()).toEqual([PIECES.join(' ')]);
    expect(turns()).toEqual([PIECES.join(' ')]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(PIECES.join(' '));
    expect(judgedWords.at(-1)).toBe(PIECES.join(' '));
    expect(said()).toEqual(['Sounds good, number 1.']);
    expect(requests()).toEqual(['done']);
  });

  it('is sent to the page again under the same id, whole', async () => {
    const frames: Array<{ id: string; content: string }> = [];
    const off = onBroadcast((e) => { if (e.type === 'chat:message' && e.message.role === 'user') frames.push({ id: e.message.id, content: e.message.content }); });
    await goesOnAfter();
    await quiet();
    off();
    expect(new Set(frames.map((f) => f.id)).size).toBe(1);
    expect(frames.map((f) => f.content)).toEqual([PIECES[0], `${PIECES[0]} ${PIECES[1]}`, PIECES.join(' ')]);
  });

  it('is three messages when something was typed between', async () => {
    whileGettingReady = async () => { await type(PIECES[1]); await speak(PIECES[2]); };
    await speak(PIECES[0]);
    await quiet();
    expect(await shown()).toEqual(PIECES);
    await settled(['done', 'done', 'done']);
  });

  it('is two messages when a Stop came between', async () => {
    whileGettingReady = async () => { stopByOwner(box.MAIN); await speak(PIECES[1]); };
    await speak(PIECES[0]);
    await quiet();
    expect(await shown()).toEqual([PIECES[0], PIECES[1]]);
    await settled(['abandoned', 'done']);
  });

  it('is not joined to a waiting message already quoted to the busy agent', async () => {
    toolCalls = [{ id: 'c1', name: 'list_agents', arguments: {} }];
    whileAnswering = async () => { await speak(PIECES[1]); whileAnswering = () => speak(PIECES[2]); };
    await speak(PIECES[0]);
    await quiet();
    expect(calls[1]).toContain('While you are working');
    expect(await shown()).toEqual(PIECES);
    expect(requests()).toEqual(['done', 'done', 'done']);
  });
});

describe('typed pieces of one thought', () => {
  it('stored before the first model call get one turn, one call and one answer', async () => {
    whileJudging = async () => { await type(PIECES[1]); await type(PIECES[2]); };
    await type(PIECES[0]);
    await quiet();
    expect(turns()).toEqual([PIECES[0]]);
    expect(calls).toHaveLength(1);
    for (const p of PIECES) expect(calls[0]).toContain(p);
    expect(said()).toEqual(['Sounds good, number 1.']);
    expect(requests()).toEqual(['done', 'done', 'done']);
  });
});

describe.each([['spoken', speak], ['typed', type]] as const)('a %s piece', (_door, say) => {
  it('that comes after the model call has begun is a message with its own turn', async () => {
    whileAnswering = () => say(PIECES[1]);
    await say(PIECES[0]);
    await quiet();
    expect(await shown()).toEqual([PIECES[0], PIECES[1]]);
    expect(turns()).toEqual([PIECES[0], PIECES[1]]);
    expect(calls[0]).not.toContain(PIECES[1]);
    expect(said()).toEqual(['Sounds good, number 1.', 'Sounds good, number 2.']);
    expect(requests()).toEqual(['done', 'done']);
  });
});

describe.each([['typed', type, speak], ['spoken', speak, type]] as const)('a %s message', (_door, say, sayOtherwise) => {
  it('and a late one by the other door are answered once each, by their own turns', async () => {
    whileGettingReady = () => sayOtherwise(PIECES[1]);
    await say(PIECES[0]);
    await quiet();
    expect(turns()).toEqual([PIECES[0], PIECES[1]]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain(PIECES[1]);
    expect(said()).toEqual(['Sounds good, number 1.', 'Sounds good, number 2.']);
    expect(requests()).toEqual(['done', 'done']);
  });
});

describe('text messages, whose reply is still queued when the turn ends', () => {
  const late = async (): Promise<void> => {
    whileJudging = async () => { await text(PIECES[1]); await text(PIECES[2]); };
    await text(PIECES[0]);
  };
  const waiting = async (): Promise<void> => { await storeText(PIECES[0]); await storeText(PIECES[1]); await text(PIECES[2]); };

  it.each([['stored before the first model call', late], ['all waiting at pick-up', waiting]])('%s get one turn, one call and one answer', async (_when, send) => {
    await send();
    await quiet();
    await vi.waitFor(() => expect(replies()).toEqual(['delivered']), { timeout: 10_000 });
    await quiet();
    expect(turns()).toHaveLength(1);
    expect(calls).toHaveLength(1);
    for (const p of PIECES) expect(calls[0]).toContain(p);
    expect(replies()).toEqual(['delivered']);
    expect(requests()).toEqual(['done', 'done', 'done']);
  }, 30_000);

  it('all end failed when that reply fails for good, so none is lost or left waiting', async () => {
    messagesWorks = false;
    await late();
    await quiet();
    expect(requests()).toEqual(['claimed', 'claimed', 'claimed']);
    for (let hour = 1; hour <= 6; hour += 1) await deliverDueReplies(Date.now() + hour * 3_600_000);
    await quiet();
    expect(replies()).toEqual(['failed']);
    expect(requests()).toEqual(['failed', 'failed', 'failed']);
    expect(all("SELECT content FROM messages WHERE seq > ? AND role = 'system' AND content LIKE '[Reply routed via iMessage%' ORDER BY seq", from.seq).at(-1)).toContain('not delivered');
    expect(calls).toHaveLength(1);
  }, 30_000);
});

describe('what a late piece brings', () => {
  it('a job in it is judged, so the turn is not called a quick chat', async () => {
    isWork = (words) => words.includes('compare three painters');
    whileJudging = () => type('Then compare three painters and plan the week.');
    await type(PIECES[0]);
    await quiet();
    expect(judgedWords).toEqual([PIECES[0], `${PIECES[0]}\nThen compare three painters and plan the week.`]);
    expect(calls[0]).not.toContain('quick conversational request');
  });

  it('a picture in it reaches the model on the first call', async () => {
    const file = path.join(process.env.DOJO_HOME!, 'shed.png');
    fs.writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    whileJudging = () => type(PIECES[1], [{ fileId: 'f1', filename: 'shed.png', mimeType: 'image/png', size: fs.statSync(file).size, path: file, category: 'image' }]);
    await type(PIECES[0]);
    await quiet();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('"type":"image"');
  });

  it('a notice that arrived beside it keeps the wake that serves it', async () => {
    whileJudging = async () => {
      await type(PIECES[1]);
      insertMessage({ agentId: box.MAIN, role: 'user', content: '[SOURCE: EMAIL] New mail from shop@example.com', channel: 'email', authorized: false,
        inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'agent', authorized: false, relation: 'third_party', sender: 'shop@example.com' }) } as Parameters<typeof insertMessage>[0]);
      void getAgentRuntime().handleMessage(box.MAIN, '');
    };
    await type(PIECES[0]);
    await quiet();
    expect(requests().slice(0, 2)).toEqual(['done', 'done']);
    expect(turns()).toHaveLength(2);
  });
});
