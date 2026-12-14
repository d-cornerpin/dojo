// A promise the agent made for someone else is that person's work, not the agent's: its row stays open while the
// promise is open, its engine event survives the serve boundary, and the Dojo's own door reads it as the asker.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const wake = vi.hoisted(() => vi.fn(async (_agentId: string, _content: string) => 'ran'));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: wake }) }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { scratchDojo, MAIN } = await import('../../tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('promise');
const { getDb } = await import('../../../db/connection.js');

const { insertMessage, insertEngineEventIfAbsent } = await import('../../../memory/message-store.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { computeTurnAddress } = await import('../turn-address.js');
const { resolveServedWork } = await import('../stale-work-ids.js');
const { spentTask } = await import('../work-lineage.js');
const { retireSpentEngineEvents } = await import('../counterparty.js');
const { askerOf } = await import('../../../work/done/asker.js');
const { dismissCommitment } = await import('../../../work/store.js');
const { gatesForCall } = await import('../../tools/gates.js');
const { evaluateGate } = await import('../../tools/gate-eval.js');
const { NOTHING_RAN } = await import('../../engine-lines.js');

const CONTACT = '+15550001111';
const OWNER_ASK = 'will you look at the permit';
const CONTACT_ASK = 'is the roof quote ready';
const PROMPT_ASK = 'nothing was asked, the agent thought of it';

/** The person's request as the turn that answers it: the promise is rooted in it. */
function askOf(kind: 'owner' | 'contact', content: string): { id: string; sourceMessageId: string; conversationId: string } {
  const owner = kind === 'owner';
  const m = insertMessage({
    agentId: MAIN, role: 'user', content, channel: owner ? 'dashboard' : 'imessage',
    senderId: owner ? 'owner' : CONTACT, authorized: true,
    inboundMeta: JSON.stringify(owner
      ? { channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }
      : { channel: 'imessage', authorized: true, sender: CONTACT, relation: 'known_contact' }),
  });
  return { id: m.id, sourceMessageId: m.id, conversationId: (getDb().prepare('SELECT conversation_id FROM messages WHERE id = ?').get(m.id) as { conversation_id: string } | undefined)?.conversation_id ?? '' };
}

/** The agent's own promise, made in the turn whose root is `root`, as its id. */
async function promiseMadeIn(turnNumber: number, description: string, root: { kind: 'ask'; id: string; sourceMessageId: string; conversationId: string } | null): Promise<string> {
  const ctx = openTurnContext(MAIN);
  ctx.turnNumber = turnNumber;
  ctx.root = root;
  const out = await text(MAIN, 'work_open', { kind: 'commitment', description });
  expect(out).toContain('[OK]');
  const row = getDb().prepare('SELECT id FROM work WHERE kind = ? AND agent_id = ? AND title = ?')
    .get('commitment', MAIN, description) as { id: string } | undefined;
  return row?.id ?? '';
}

/** What the tool door's gates answer for this call: the first refusal's words, or null when every gate lets it through. */
async function refusalOf(name: string, args: Record<string, unknown> = {}): Promise<string | null> {
  const resolveRef = (_entity: 'agent' | 'group', ref: string): { id: string; createdBy: string | null; label: string } | null => {
    const r = getDb().prepare('SELECT id, created_by, name FROM agents WHERE id = ?').get(ref) as
      | { id: string; created_by: string | null; name: string } | undefined;
    return r ? { id: r.id, createdBy: r.created_by, label: r.name } : null;
  };
  for (const gate of gatesForCall(name, args)) {
    const out = await evaluateGate(gate, { agentId: MAIN, name, args, resolveRef });
    if (!out.verdict.allowed) return out.verdict.blockedMessage ?? out.verdict.reason;
  }
  return null;
}

/** The engine turn that serves the promise `taskId`. */
function engineTurnServing(taskId: string): void {
  const ctx = openTurnContext(MAIN);
  ctx.address = computeTurnAddress({
    counterparty: { kind: 'user', name: 'the neighbour', relation: 'known_contact', channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false },
    isEngineTurn: true, inboundChannel: null, inboundContext: null, autoRoutes: true,
  });
  ctx.servedWork = resolveServedWork(taskId, null);
}

let contactPromise = '';
let ownerPromise = '';
let promptPromise = '';

beforeEach(() => {
  for (const table of ['work_events', 'deliveries', 'turns', 'messages', 'work']) getDb().prepare(`DELETE FROM ${table}`).run();
  contactPromise = '';
  ownerPromise = '';
  promptPromise = '';
  wake.mockReset();
  wake.mockImplementation(async (id: string) => {
    getDb().prepare("UPDATE messages SET served_by_turn = 1 WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL").run(id);
    return 'ran';
  });
});

afterEach(() => {
  endTurnContext(MAIN);
  vi.useRealTimers();
});

describe('a promise with a time', () => {
  it('is open work while it stands, and spent once it is dropped', async () => {
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...askOf('contact', CONTACT_ASK) });
    expect(spentTask(contactPromise)).toBeNull();
    dismissCommitment(contactPromise, { agentId: MAIN, reason: 'no longer needed' });
    expect(spentTask(contactPromise)).not.toBeNull();
  });

  it('leaves its engine event on its way, and retires it once the promise is dropped', async () => {
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...askOf('contact', CONTACT_ASK) });
    const ev = insertEngineEventIfAbsent({
      agentId: MAIN, content: '[SOURCE: PROMISE DUE] x', originIntent: 'promise_due',
      work: { taskId: contactPromise, runId: null, rootKind: null, rootId: null },
    });
    expect(ev).not.toBeNull();
    expect(retireSpentEngineEvents(MAIN)).toBe(0);
    expect((getDb().prepare('SELECT swept_at FROM messages WHERE id = ?').get(ev!.id) as { swept_at: number | null }).swept_at).toBeNull();
    dismissCommitment(contactPromise, { agentId: MAIN, reason: 'no longer needed' });
    expect(retireSpentEngineEvents(MAIN)).toBe(1);
  });

  it('names its own asker, and the agent when no one asked', async () => {
    const contact = askOf('contact', CONTACT_ASK);
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...contact });
    ownerPromise = await promiseMadeIn(2, OWNER_ASK, { kind: 'ask', ...askOf('owner', OWNER_ASK) });
    promptPromise = await promiseMadeIn(3, PROMPT_ASK, null);

    expect(askerOf(contactPromise)).toMatchObject({ kind: 'person', owner: false, senderId: CONTACT });
    expect(askerOf(ownerPromise)).toMatchObject({ kind: 'person', owner: true });
    expect(askerOf(promptPromise)).toMatchObject({ kind: 'person', owner: true });
  });

  it('opens the Dojo only for the promise the owner asked for', async () => {
    const SWITCH = { channel: 'no-such-channel', enabled: false };
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...askOf('contact', CONTACT_ASK) });
    ownerPromise = await promiseMadeIn(2, OWNER_ASK, { kind: 'ask', ...askOf('owner', OWNER_ASK) });

    engineTurnServing(contactPromise);
    const refused = await refusalOf('set_channel', SWITCH);
    expect(refused).toContain(NOTHING_RAN);
    expect(refused).toContain('runs work someone else asked for');
    engineTurnServing(ownerPromise);
    expect(await refusalOf('set_channel', SWITCH)).toBeNull();
  });
});
