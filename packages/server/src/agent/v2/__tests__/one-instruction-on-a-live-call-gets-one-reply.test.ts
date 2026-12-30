// On a phone call and by voice the agent, silent after its start line, is asked whether that line said it all.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const line = vi.hoisted(() => ({ said: [] as string[], generation: 0, hushed: false, ended: false }));
const shown = vi.hoisted(() => [] as Array<{ type: string; error?: string }>);
vi.mock('../../../gateway/ws.js', async (orig) => {
  const real = await orig<{ broadcast: (e: { type: string }) => void }>();
  return { ...real, broadcast: (e: { type: string }) => { shown.push(e); real.broadcast(e); } };
});
vi.mock('../../../twilio/call-session.js', async (orig) => ({ ...(await orig<object>()), getCallSession: () => ({
  isEnded: () => line.ended, getSpeechGeneration: () => line.generation, dropQueuedSpeech: () => {},
  queueAgentSay: async (text: string) => { 
    if (!line.hushed) { line.said.push(text); return true; }
    line.hushed = false;
    await new Promise((r) => { setTimeout(r, 20); });   // the caller speaks while it sounds
    line.generation += 1;
    return false;
  },
}) }));
vi.mock('../../../voice/filler-phrases.js', () => ({ pickFillerPhrase: () => 'filler' }));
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
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { AGENT, cards, db, forcedCalls, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); freshDesk(runMigrations); line.said.length = 0; line.hushed = false; line.ended = false; shown.length = 0; });
afterEach(() => { vi.useRealTimers(); });

const OWNER = '+12025550100';
async function turn(by: 'voice' | 'phone', message: string, startLine: string, then: typeof model.script, atStartLine: () => void = () => {}): Promise<void> {
  if (by === 'voice') expect((await submitUserMessage(AGENT, message, undefined, 'voice')).ok).toBe(true);
  else {
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([{ address: OWNER, name: 'Sam', is_primary: true }]));
    const conversationId = resolveOrCreateConversation(AGENT, { channel: 'phone', provider: 'twilio', counterpartyId: OWNER, threadRoot: null });
    insertInboundMessageIfAbsent({ id: 'in-1', agentId: AGENT, role: 'user', content: message, conversationId, channel: 'phone', senderId: OWNER, authorized: true });
    recordInboundMeta('in-1', { channel: 'phone', accountKind: 'agent', authorized: true, sender: OWNER, recipientAddress: OWNER, phoneFromNumber: OWNER, phoneCallSid: 'CA1', relation: 'owner', chatType: 'dm' });
  }
  model.script.push(
    { toolCalls: [{ id: 'c1', name: 'vault_search', arguments: { query: 'x' } }], during: () => { vi.setSystemTime(Date.now() + 31_000); } },
    { content: startLine, toolCalls: [{ id: 'c2', name: 'vault_remember', arguments: { content: 'x' } }], during: atStartLine },
    { content: '[no-reply]' }, ...then,
  );
  await runV2Turn(AGENT);
}
const told = (): string[] => (db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND lane = 'owner' AND content NOT LIKE '[{%' ORDER BY seq")
  .all() as Array<{ content: string }>).map((r) => r.content);
const askState = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;

describe.each(['voice', 'phone'] as const)('by %s', (by) => {
  it('an instruction its start line confirmed closes with that one line and no card', async () => {
    await turn(by, 'Never tell me about the deals shop again.', 'Understood, never again.', [{ content: '[no-reply]' }]);
    expect(told()).toEqual(['Understood, never again.']);
    expect(askState()).toBe('abandoned');
    expect(cards()).toEqual([]);
    expect(forcedCalls()).toBe(0);
    if (by === 'phone') expect(line.said.filter((s) => s.startsWith('Understood'))).toEqual(['Understood, never again.']);
  });

  it('a question with only "On it." said gets its answer in the same turn', async () => {
    await turn(by, 'Which of the three quotes should I take?', 'On it.', [{ content: 'Take the second one.' }]);
    expect(told()).toEqual(['On it.', 'Take the second one.']);
    expect(askState()).toBe('done');
    if (by === 'phone') expect(line.said).toContain('Take the second one.');
  });
});

it.each(['voice', 'phone'] as const)('by %s, a line written alone after its calls were held for it is said once, and the work and the answer follow', async (by) => {
  const work = { toolCalls: [{ id: 'c3', name: 'file_write', arguments: { path: '/tmp/a.txt', content: 'x' } }] };
  await turn(by, 'Which of the three quotes should I take?', '', [], () => { model.script.splice(0, 1, work, { content: 'On it.' }, work, { content: 'Take the second one.' }); });
  expect(told()).toEqual(['On it.', 'Take the second one.']);
  expect(toolsRun).toEqual(['vault_search', 'vault_remember', 'file_write']);
  expect(askState()).toBe('done');
  if (by === 'phone') expect(line.said.filter((s) => s === 'On it.' || s.startsWith('Take'))).toEqual(['On it.', 'Take the second one.']);
});

it.each(['voice', 'phone'] as const)('by %s, empty answers after the start line show no card: the agent is asked, and may choose silence', async (by) => {
  await turn(by, 'Never tell me about the deals shop again.', 'Understood, never again.', [], () => { model.script[0] = {}; model.script.push({}, { content: '[no-reply]' }); });
  expect(shown.filter((e) => e.type === 'chat:error')).toEqual([]);
  expect(told()).toEqual(['Understood, never again.']);
  expect(askState()).toBe('abandoned');
});

it.each([['talked over', () => { line.hushed = true; }], ['spoken into a call that had ended', () => { line.ended = true; }]])(
  'a start line %s is not one the caller has, in this turn or the next: the request stays owed', async (_name, atStartLine) => {
    await turn('phone', 'Never tell me about the deals shop again.', 'Understood, never again.', [{ content: '[no-reply]' }], atStartLine);
    expect(askState()).toBe('open');
    vi.setSystemTime(Date.now() + 3_600_000);
    model.script.length = 0;
    model.script.push({ content: '[no-reply]' }, { content: '[no-reply]' });
    await runV2Turn(AGENT);
    expect(askState()).toBe('open');
  });
