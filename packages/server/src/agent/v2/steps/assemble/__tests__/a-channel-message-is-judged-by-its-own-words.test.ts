// "Is this work", the technique match and the presence hint read what the person wrote, never the header, fence and
// notice the platform puts around a message that came by text, mail, Teams or phone. The real step over a real database;
// faked: the context build, the embedding search and the decision model.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/assembler.js', () => ({
  assembleContext: async () => ({ systemPrompt: 's', messages: [{ role: 'user', content: 'x' }], freshTailDropped: 0, allocation: null }),
}));
const searched = vi.hoisted(() => [] as string[]);
vi.mock('../../../../../memory/vector-search.js', () => ({ vectorSearch: async (q: string) => { searched.push(q); return []; } }));

import { runMigrations } from '../../../../../db/migrations.js';
import { installJudgment } from '../../../../decision-hooks.js';
import { endTurnContext, openTurnContext } from '../../../../turn-context.js';
import { mailNoticeContent, teamsInboundContent } from '../../../../../tools/inbound-fences.js';
import { advance, initState } from '../../../state.js';
import { runAssemble, ASSEMBLE_PHASE, type AssembleContext } from '../index.js';

const AGENT = 'courier';
const WORK = 'Research three venues, compare the prices and draft a plan.';
const imessage = (text: string): string => '[SOURCE: IMESSAGE FROM Owner (owner@example.com) - this person texted YOUR OWN iMessage account. '
  + `To reply, call imessage_send, or just write your reply and the engine delivers it. Do NOT send it to the wrong person.] ${text}`;
const teams = (text: string): string => teamsInboundContent({
  senderEmail: 'guest@example.com', senderName: 'Guest', chatTopic: null, chatType: 'oneOnOne', time: '09:00', body: text, chatId: 'c-9' });

/** One first round for this stored message: what the decision model was asked, and the verdict the turn keeps. */
async function round(channel: string, content: string, meta: object, answer: Record<string, boolean> | null) {
  const asked: string[] = [];
  installJudgment(async (_q, ask) => { asked.push((ask.state as { message: string }).message); return answer; });
  mockDb.current!.prepare(`INSERT INTO messages (id, agent_id, role, content, channel, inbound_meta) VALUES ('m-1', ?, 'user', ?, ?, ?)`)
    .run(AGENT, content, channel, JSON.stringify(meta));
  const turnCtx = openTurnContext(AGENT);
  turnCtx.root = { kind: 'ask', id: 'm-1', sourceMessageId: 'm-1', conversationId: null };
  const out = await runAssemble(advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { phase: ASSEMBLE_PHASE, loopCount: 1 }), {
    agentId: AGENT, turnCtx, turnNumber: 1, db: mockDb.current!, contextModelId: 'm', contextWindow: 200_000,
    counterparty: { kind: 'user', name: 'Owner', relation: 'owner', channel, senderId: null, threadId: null, senderIsAgent: false },
    chosenConvKey: 'k', hasUnansweredUser: true, isA2ATurn: false, isEngineTurn: false, isNotificationTurn: false,
    lastUserMessageContent: content, latestTtsEngine: null, latestUserSource: 'text', mostRecentIsA2A: false, pendingEngineEvent: null,
    mostRecentInbound: null, waitingConvs: [], engineStartAckDeliveredThisTurn: false, startAckRepliedNow: () => false,
    isAutoRouted: false, revertTriggerStampOnAbort: () => undefined,
  } as unknown as AssembleContext);
  if (out.directive !== 'proceed') throw new Error('the step did not proceed');
  return { asked, verdict: turnCtx.inboundClassifiedAsWork, said: out.modelContext.lastUserMessageContent };
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.pragma('foreign_keys = OFF');
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Courier', 'idle', '{}')").run(AGENT);
  mockDb.current.prepare("INSERT INTO techniques (id, name, state, directory_path, enabled) VALUES ('t', 'T', 'published', '/nowhere', 1)").run();
  searched.length = 0;
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

describe('a channel message is judged by its own words', () => {
  it('a job sent by iMessage is recorded as work on the turn', async () => {
    const r = await round('imessage', imessage(WORK), { channel: 'imessage' }, { needs_several_steps: true });
    expect(r).toEqual({ asked: [WORK], verdict: true, said: WORK });
    expect(searched).toEqual([WORK]);
  });

  it.each([['imessage', imessage('hello')], ['teams', teams('hello')]])(
    'with no answer from the decision model, a greeting by %s is not work', async (channel, content) => {
      expect((await round(channel, content, { channel }, null)).verdict).toBeUndefined();
    });

  it('with no answer, a job by Teams still is work', async () => {
    expect((await round('teams', teams(WORK), { channel: 'teams' }, null)).verdict).toBe(true);
  });

  it('a mail is judged by its subject and text, not by the notice around them', async () => {
    const content = mailNoticeContent({ provider: 'GMAIL', accountSuffix: 'agent', account: 'agent@example.com', ownerName: 'Owner', kind: 'agent',
      fromAddr: 'guest@example.com', from: 'Guest <guest@example.com>', subject: 'Hello', date: 'today', snippet: 'Good morning.', messageId: 'x',
      directToAgent: true, toolHint: 'gmail_read' });
    const r = await round('email', content, { channel: 'email', sender: 'guest@example.com', emailSubject: 'Hello', emailSnippet: 'Good morning.' }, null);
    expect(r).toMatchObject({ asked: ['From: guest@example.com\nSubject: Hello\nGood morning.'], verdict: undefined });
  });

  it("the owner's confirmed mail is judged by all of it, past the end of the provider's preview", async () => {
    const words = `${'It was good to see everyone at the harbour on Sunday. '.repeat(4)}${WORK}`;
    const from = 'owner@example.com';
    const snippet = words.slice(0, 200);
    const content = mailNoticeContent({ provider: 'GMAIL', accountSuffix: 'agent', account: 'agent@example.com', ownerName: 'Owner', kind: 'agent',
      fromAddr: from, from, subject: 'Hello', date: 'today', snippet, messageId: 'x', directToAgent: true, toolHint: 'gmail_read',
      addressing: { to: [{ address: 'agent@example.com' }], cc: [], placement: 'to' }, ownerEmail: { state: 'confirmed', words } });
    const r = await round('email', content, { channel: 'email', accountKind: 'agent', relation: 'owner', sender: from, emailSubject: 'Hello',
      emailSnippet: snippet, ownerWords: words, ownerWordsAt: 1 }, null);
    expect(r).toMatchObject({ asked: [`From: ${from}\nSubject: Hello\n${words}`], verdict: true });
  });
});
