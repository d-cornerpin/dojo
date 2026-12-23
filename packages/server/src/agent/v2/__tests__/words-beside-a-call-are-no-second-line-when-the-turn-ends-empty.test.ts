// Start line, words beside a tool call, then empty answers: the agent is asked what is still owed, so those words are
// no second line; if the question comes back empty too they are sent, never silence. On a phone call the question quotes
// all the caller heard, and an agent with nothing to add leaves those words as the reply, spoken once.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const caller = vi.hoisted(() => ({ heard: [] as string[], talksOver: '' }));
const shown = vi.hoisted(() => [] as string[]);
vi.mock('../../../gateway/ws.js', async (orig) => {
  const real = await orig<{ broadcast: (e: { type: string }) => void }>();
  return { ...real, broadcast: (e: { type: string }) => { shown.push(e.type); real.broadcast(e); } };
});
vi.mock('../../../twilio/call-session.js', async (orig) => ({ ...(await orig<object>()), getCallSession: () => ({
  isEnded: () => false, getSpeechGeneration: () => 0, dropQueuedSpeech: () => {},
  queueAgentSay: async (text: string) => { if (text === caller.talksOver) return false; caller.heard.push(text); return true; },
}) }));
vi.mock('../../../voice/filler-phrases.js', () => ({ pickFillerPhrase: () => 'filler' }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, db, freshDesk, model } from './helpers/scripted-turn.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); freshDesk(runMigrations); caller.heard.length = 0; caller.talksOver = ''; shown.length = 0; });
afterEach(() => { vi.useRealTimers(); });

const OWNER = '+12025550100';
type Channel = 'dashboard' | 'voice' | 'imessage' | 'phone';
async function arrive(by: Channel, message: string): Promise<void> {
  if (by === 'dashboard' || by === 'voice') {
    expect((await submitUserMessage(AGENT, message, undefined, by === 'voice' ? 'voice' : undefined)).ok).toBe(true);
    return;
  }
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([{ address: OWNER, name: 'Sam', is_primary: true }]));
  clearPlatformConfigCache();
  const conversationId = resolveOrCreateConversation(AGENT, { channel: by, provider: by === 'phone' ? 'twilio' : by, counterpartyId: OWNER, threadRoot: null });
  insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: message, conversationId, channel: by, senderId: OWNER, authorized: true });
  recordInboundMeta('in-1', { channel: by, accountKind: 'agent', authorized: true, sender: OWNER, recipientAddress: OWNER, relation: 'owner', chatType: 'dm',
    ...(by === 'phone' ? { phoneFromNumber: OWNER, phoneCallSid: 'CA1' } : {}) });
}

const call = (name: string) => ({ id: `c-${name}`, name, arguments: { query: 'x' } });
const sent = (): void => { db().prepare("UPDATE deliveries SET outcome = 'delivered' WHERE tool = 'engine-ack' AND outcome = 'pending'").run(); };
/** The start line, then `words` beside a tool call, then `then`; a call past the script writes nothing. */
async function turn(by: Channel, message: string, line: string, words: string, then: typeof model.script): Promise<void> {
  await arrive(by, message);
  model.script.push(
    { toolCalls: [call('vault_search')], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
    { content: line, toolCalls: [call('vault_remember')] },
    { content: words, toolCalls: [call('work_update')], during: sent },
    ...then,
  );
  await runV2Turn(AGENT);
}
const told = (): string[] => (db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND lane = 'owner' AND content NOT LIKE '[{%' ORDER BY seq")
  .all() as Array<{ content: string }>).map((r) => r.content);
/** An answered request; by iMessage it stays claimed while its text is on the way. */
const answered = (by: Channel): string => (by === 'imessage' ? 'claimed' : 'done');
const askState = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;

describe.each(['dashboard', 'voice', 'imessage'] as const)('by %s', (by) => {
  it('an instruction gets its one line: asked, the agent chooses silence', async () => {
    await turn(by, 'Never tell me about the deals shop again.', 'Understood, never again.', 'Saved it.', [{}, {}, { content: '[no-reply]' }]);
    expect(told()).toEqual(['Understood, never again.']);
    expect(askState()).toBe('abandoned');
  });

  it('a question whose answer stood beside the call gets it once, from the question', async () => {
    await turn(by, 'Which quote should I take?', 'On it.', 'Take the second.', [{}, {}, { content: 'Take the second.' }]);
    expect(told()).toEqual(['On it.', 'Take the second.']);
    expect(askState()).toBe(answered(by));
  });

  it('nothing but empty answers, the question included: the words beside the call are sent', async () => {
    await turn(by, 'Which quote should I take?', 'On it.', 'Take the second.', []);
    expect(told()).toEqual(['On it.', 'Take the second.']);
    expect(askState()).toBe(answered(by));
  });
});

const heard = (): string[] => caller.heard.filter((t) => t !== 'filler');
const question = (): string => (db().prepare("SELECT content FROM messages WHERE content LIKE '[Engine: all %' ORDER BY seq DESC").get() as { content: string } | undefined)?.content ?? '';
const SILENT = { content: '[no-reply]' };
const ANSWER = { content: 'Take the second.' };
const ASK = 'Which quote should I take?';

describe.each([['[no-reply]', [SILENT]], ['empty answers', [{}, {}]]])('by phone, ending in %s', (_end, end) => {
  it.each([
    ['an instruction', 'Never tell me about the deals shop again.', 'Understood, never again.', 'Saved it.'],
    ['a question whose answer stood beside the call', ASK, 'On it.', 'Take the second.'],
  ])('%s: asked with all the caller heard, the agent adds nothing, and each line is heard once', async (_name, message, line, words) => {
    await turn('phone', message, line, words, [...end, SILENT]);
    expect(question()).toContain(`"${line} ${words}"`);
    expect(heard()).toEqual([line, words]);
    expect(told()).toEqual([line, words]);
    expect(askState()).toBe('done');
  });

  it('a working line beside the call is no answer: the caller gets it', async () => {
    await turn('phone', ASK, 'On it.', 'Checking the page again.', [...end, ANSWER]);
    expect(heard()).toEqual(['On it.', 'Checking the page again.', 'Take the second.']);
    expect(askState()).toBe('done');
  });

  it('an answer the caller talked over is not quoted, and is given', async () => {
    caller.talksOver = 'Take the second one, I think.';
    await turn('phone', ASK, 'On it.', caller.talksOver, [...end, ANSWER]);
    expect(question()).toContain('"On it."');
    expect(heard()).toEqual(['On it.', 'Take the second.']);
    expect(askState()).toBe('done');
  });

  it('an answer the caller talked over is never recorded as given', async () => {
    caller.talksOver = 'Take the second.';
    await turn('phone', ASK, 'On it.', caller.talksOver, [...end, SILENT]);
    expect(told()).toEqual(['On it.']);
  });

  it('a start line said again after a cut turn is no answer: the caller gets it', async () => {
    await arrive('phone', ASK);
    model.script.push(
      { toolCalls: [call('vault_search')], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
      { content: 'On it.', toolCalls: [call('vault_remember')] },
      { during: () => { throw new Error('the model went away'); } },
    );
    await runV2Turn(AGENT).catch(() => undefined);
    vi.setSystemTime(Date.now() + 3_600_000);
    model.script.length = 0;
    model.script.push({ content: 'On it.', toolCalls: [call('work_update')] }, ...end, ANSWER);
    await runV2Turn(AGENT);
    expect(heard()).toEqual(['On it.', 'On it.', 'Take the second.']);
    expect(askState()).toBe('done');
  });

  it.each([['the answer', 'Take the second.', SILENT, []], ['a working line', 'Let me look.', ANSWER, ['Take the second.']]])(
    'with no start line, %s beside the call: the caller has the answer once, and no card says otherwise', async (_name, words, then, after) => {
      await arrive('phone', ASK);
      model.script.push({ content: words, toolCalls: [call('vault_search')] }, ...end, then);
      await runV2Turn(AGENT);
      expect(heard()).toEqual([words, ...after]);
      expect(told()).toEqual(['Take the second.']);
      expect(shown).not.toContain('chat:error');
      expect(askState()).toBe('done');
    });
});

it('by phone, nothing but empty answers, the question included: the words heard are kept and not spoken again', async () => {
  await turn('phone', ASK, 'On it.', 'Take the second.', []);
  expect(heard()).toEqual(['On it.', 'Take the second.']);
  expect(told()).toEqual(['On it.', 'Take the second.']);
});

it('by phone, a last line of its own after the answer is spoken too', async () => {
  await turn('phone', ASK, 'On it.', 'Take the second.', [{ content: 'Anything else?' }]);
  expect(heard()).toEqual(['On it.', 'Take the second.', 'Anything else?']);
  expect(askState()).toBe('done');
});

it('by phone with no start line, an answer beside the call and then only empty answers: no card tells the owner it was empty', async () => {
  await arrive('phone', ASK);
  model.script.push({ content: 'Take the second.', toolCalls: [call('vault_search')] });
  await runV2Turn(AGENT);
  expect(heard()).toEqual(['Take the second.']);
  expect(told()).toEqual(['Take the second.']);
  expect(shown).not.toContain('chat:error');
  expect(askState()).toBe('done');
});

// With no start line, words the caller talked over are not theirs: the request is still owed.
describe.each([['[no-reply]', [SILENT]], ['empty answers', [{}, {}]]])('by phone with no start line, ending in %s', (_end, end) => {
  async function run(beside: string[], talksOver: string, then: typeof model.script): Promise<void> {
    await arrive('phone', ASK);
    caller.talksOver = talksOver;
    model.script.push(...beside.map((content, i) => ({ content, toolCalls: [call(i ? 'work_update' : 'vault_search')] })), ...end, ...then);
    await runV2Turn(AGENT);
  }

  it('an answer talked over whole is given', async () => {
    await run(['Take the second one, I think.'], 'Take the second one, I think.', [ANSWER]);
    expect(heard()).toEqual(['Take the second.']);
    expect(told()).toEqual(['Take the second.']);
    expect(askState()).toBe('done');
  });

  it('an answer talked over in the middle is given, after what was heard', async () => {
    await run(['Two quotes came in.', 'The second is the better one.'], 'The second is the better one.', [ANSWER]);
    expect(heard()).toEqual(['Two quotes came in.', 'Take the second.']);
    expect(askState()).toBe('done');
  });

  it('an answer not talked over is heard once', async () => {
    await run(['Take the second.'], '', [SILENT]);
    expect(heard()).toEqual(['Take the second.']);
    expect(told()).toEqual(['Take the second.']);
    expect(askState()).toBe('done');
  });

  it('an answer talked over is never recorded as given when the agent then says nothing', async () => {
    await run(['Take the second one, I think.'], 'Take the second one, I think.', [SILENT, SILENT]);
    expect(heard()).toEqual([]);
    expect(told()).toEqual([]);
    expect(askState()).not.toBe('done');
  });
});
