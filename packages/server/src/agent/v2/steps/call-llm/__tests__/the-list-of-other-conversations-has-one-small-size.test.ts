// The list of the agent's other conversations stands behind the cached conversation and is billed again with each
// new message: it has one small size on every window, names the newest waiting people and counts the rest.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../../../tools/surface.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../../../../db/connection.js', async () => (await import('../../../../__tests__/fixtures/provider-wire.js')).connectionModule());
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, db } from '../../../../__tests__/fixtures/provider-wire.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { openTurnContext, endTurnContext } from '../../../../turn-context.js';
import { advance, initState } from '../../../state.js';
import { injectAndRecord, type PreCallInjectionInputs } from '../pre-call-injections.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const AGENT = 'a-anthropic';
const MODEL = 'm-anthropic';
const SERVED = 'conv-served';
const OWNER = { kind: 'user', name: 'owner', relation: 'owner', channel: 'dashboard', senderId: 'owner', threadId: null, senderIsAgent: false };

type Block = { cache_control?: unknown; text?: string };
type Sent = { messages: Array<{ role: string; content: string | Block[] }> };

const say = (role: 'user' | 'assistant', content: string, turnNumber: number): void => {
  insertMessage({ agentId: AGENT, role, lane: 'owner', senderId: role === 'user' ? 'owner' : undefined, conversationId: SERVED, turnNumber, content });
};

function seed(contextWindow: number): void {
  const d = db.current!;
  d.prepare('UPDATE models SET context_window = ? WHERE id = ?').run(contextWindow, MODEL);
  d.prepare("INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id) VALUES (?, ?, 'dashboard', NULL, 'owner')").run(SERVED, AGENT);
  const conversation = d.prepare("INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, counterparty_name) VALUES (?, ?, 'imessage', 'imessage', ?, ?)");
  const message = d.prepare("INSERT INTO messages (id, agent_id, conversation_id, role, content, created_at, display_kind) VALUES (?, ?, ?, 'user', ?, ?, 'user-text')");
  const newest = Date.UTC(2026, 0, 15, 12);
  d.transaction(() => {
    for (let i = 0; i < 2000; i++) {
      conversation.run(`w${i}`, AGENT, `id-${i}`, `contact ${i}`);
      message.run(`wm${i}`, AGENT, `w${i}`, 'Is the delivery on its way? '.repeat(20), newest - i * 60_000);
    }
  })();
  for (let t = 1; t <= 6; t++) { say('user', `Question ${t} about the garden plan.`, t); say('assistant', `Answer ${t} about the garden plan.`, t); }
  say('user', 'And the seeds?', 7);
}

/** One first call of an owner's turn, from the assembly to the request that leaves. */
async function callOnce(turnNumber: number): Promise<Sent> {
  const [{ assembleContext }, { callModel }] = await Promise.all([import('../../../../../memory/assembler.js'), import('../../../../model.js')]);
  const turnCtx = openTurnContext(AGENT);
  turnCtx.conversationId = SERVED;
  try {
    const turnContext = { counterparty: OWNER } as never;
    const ctx = await assembleContext(AGENT, MODEL, turnContext);
    const sent = await injectAndRecord(advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 }), {
      agentId: AGENT, turnNumber, modelId: MODEL, messages: [...ctx.messages], systemPrompt: ctx.systemPrompt, ctx,
      mctx: { agentId: AGENT, modelId: MODEL, turnContext }, volatileFrom: ctx.messages.length,
      counterparty: OWNER, steerAwaitingConfirm: null, turnCtx,
    } as unknown as PreCallInjectionInputs);
    await callModel({ agentId: AGENT, modelId: MODEL, messages: sent.messages, systemPrompt: ctx.systemPrompt, stableUntil: sent.volatileFrom, purpose: 'agent_turn' });
  } finally {
    endTurnContext(AGENT);
  }
  return wire.anthropic.at(-1) as Sent;
}

/** The request's texts in order: those up to the conversation's cache mark, and those behind it. */
function split(sent: Sent): { conversation: string[]; behind: string[] } {
  const blocks = sent.messages.flatMap((m) => (typeof m.content === 'string' ? [{ text: m.content } as Block] : m.content).map((b) => ({ role: m.role, b })));
  const end = blocks.findIndex(({ b }) => b.cache_control) + 1;
  const bytes = blocks.map(({ role, b }) => JSON.stringify([role, b.text]));
  return { conversation: bytes.slice(0, end), behind: bytes.slice(end) };
}

const listIn = (sent: Sent): string => split(sent).behind.find((b) => b.includes('YOUR OTHER LIVE THREADS')) ?? '';

describe('the list of other conversations has one small size', () => {
  it('two turns one message apart share the whole old conversation, and little stands behind it', async () => {
    seed(1_000_000);
    const first = split(await callOnce(7));
    say('assistant', 'The seeds go in on Monday.', 7);
    say('user', 'And the water?', 8);
    const second = split(await callOnce(8));

    expect(first.conversation.join(), 'the premise: the conversation is in front of the mark').toContain('And the seeds?');
    expect(second.conversation.slice(0, first.conversation.length)).toEqual(first.conversation);
    expect(second.conversation.join()).toContain('And the water?');
    for (const { behind } of [first, second]) expect(behind.join('').length).toBeLessThan(8_000);
  });

  it('it is the same list on a small window and on a large one: the newest by name, the rest counted', async () => {
    seed(1_000_000);
    const large = listIn(await callOnce(7));
    db.current!.prepare('UPDATE models SET context_window = 32768 WHERE id = ?').run(MODEL);
    const small = listIn(await callOnce(7));

    expect(small).toBe(large);
    expect(large).toContain('1. contact 0 (imessage)');
    const named = large.match(/\[other conversation\]/g)!.length;
    expect(named).toBeGreaterThan(5);
    expect(large).toContain(`and ${2000 - named} more threads not listed (${2000 - named} where they messaged last)`);
  });
});
