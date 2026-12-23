// Start line, words beside a tool call, then empty answers: the agent is asked what is still owed, so those words are
// no second line; if the question comes back empty too they are sent, never silence. A phone caller has already heard
// them, so there they are not asked about.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const caller = vi.hoisted(() => ({ heard: [] as string[] }));
vi.mock('../../../twilio/call-session.js', async (orig) => ({ ...(await orig<object>()), getCallSession: () => ({
  isEnded: () => false, getSpeechGeneration: () => 0, dropQueuedSpeech: () => {},
  queueAgentSay: async (text: string) => { caller.heard.push(text); return true; },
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

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); freshDesk(runMigrations); caller.heard.length = 0; });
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

// The caller hears each answer as the model ends it: nothing is said after the start line and the words beside the call.
it.each([
  ['an instruction', 'Never tell me about the deals shop again.', 'Understood, never again.', 'Saved it.'],
  ['a question whose answer stood beside the call', 'Which quote should I take?', 'On it.', 'Take the second.'],
])('by phone, %s is heard once each and not asked about', async (_name, message, line, words) => {
  await turn('phone', message, line, words, [{}, {}, { content: words }]);
  expect(caller.heard.filter((t) => t !== 'filler')).toEqual([line, words]);
  expect(told()).toEqual([line, words]);
  expect(askState()).toBe('done');
});
