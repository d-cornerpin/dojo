// A job that goes on for a caller still on the line: the answer the agent writes beside a tool call is spoken at
// once, and the turn's end says only what the caller does not have yet. Words the call dropped are said then.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const call = vi.hoisted(() => ({ said: [] as string[], heard: [] as boolean[], interrupt: false, generation: 0 }));
vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => false }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../twilio/call-session.js', async () => {
  const { recordAtDoor } = await import('../outbound.js');
  return {
    getCallSession: () => ({
      isEnded: () => false,
      getSpeechGeneration: () => call.generation,
      // The call's own door: spoken words are recorded there, dropped words leave no record.
      queueAgentSay: async (text: string) => {
        call.said.push(text);
        // The caller speaks while the voice is still making these words: they are dropped.
        if (call.interrupt) { call.interrupt = false; call.generation += 1; return false; }
        const heard = call.heard.shift() ?? true;
        if (heard) recordAtDoor({ outcome: 'delivered', channel: 'phone', tool: 'speech-out' });
        return heard;
      },
    }),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { endTurnContext } from '../../turn-context.js';
import { settleAsksAtTurnFinalize } from '../../../work/ask-settlement.js';
import { freshReplyDb, testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';
import { liveTurn } from './helpers/live-turn.js';
import { claimedAsk } from './helpers/owner-stop.js';
import { CONV, askRow } from './helpers/text-request.js';

const ANSWER = 'The venue holds 120 people and is free on the 14th.';
const MORE = 'I have asked them to hold the date.';
let ask: string;

function callTurn() {
  liveTurn(AGENT, { turnNumber: 1, root: { kind: 'ask', id: 'm-1', sourceMessageId: 'm-1', conversationId: CONV } });
  return imessageTurn(1, 'phone', { phoneCallSid: 'CA1', phoneFromNumber: PERSON });
}

/** The turn's end as the ledger settles it: the turn has ended, then its requests are looked at. */
function settle(): void {
  testDb().prepare("UPDATE turns SET ended_at = datetime('now'), exit_reason = 'answered', answered = 1 WHERE agent_id = ?").run(AGENT);
  settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1 });
}

beforeEach(() => {
  freshReplyDb(runMigrations);
  call.said = [];
  call.heard = [];
  call.interrupt = false;
  call.generation = 0;
  testDb().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'phone', ?)").run(CONV, AGENT, PERSON);
  ask = claimedAsk('m-1', CONV, 1);
});
afterEach(() => endTurnContext(AGENT));

describe("a continued job's answer is spoken once on a call", () => {
  it('the turn ends with no more words: spoken once, in the chat once, and the request is answered by it', async () => {
    const turn = callTurn();
    await turn.answerEarly(ANSWER);
    await turn.end();
    expect(call.said).toEqual([ANSWER]);
    expect(testDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant'").all(AGENT)).toEqual([{ content: ANSWER }]);
    expect(testDb().prepare('SELECT tool, outcome FROM deliveries').all()).toEqual([{ tool: 'auto-route', outcome: 'delivered' }]);
    settle();
    expect(askRow(ask).state).toBe('done');
  });

  it('a mood mark on the answer does not make it new words', async () => {
    const turn = callTurn();
    await turn.answerEarly(`((mood:happy)) ${ANSWER}`);
    await turn.end();
    expect(call.said).toHaveLength(1);
  });

  it('a final reply with more to say speaks only what follows the answer', async () => {
    const turn = callTurn();
    await turn.answerEarly(ANSWER);
    await turn.end(`${ANSWER} ${MORE}`);
    expect(call.said).toEqual([ANSWER, MORE]);
  });

  it('a different final reply is spoken whole', async () => {
    const turn = callTurn();
    await turn.answerEarly(ANSWER);
    await turn.end(MORE);
    expect(call.said).toEqual([ANSWER, MORE]);
  });

  it('an answer the call dropped is said at the end of the turn', async () => {
    call.heard = [false];
    const turn = callTurn();
    await turn.answerEarly(ANSWER);
    await turn.end();
    expect(call.said).toEqual([ANSWER, ANSWER]);
    settle();
    expect(askRow(ask).state).toBe('done');
  });

  it('an answer the caller interrupts before it sounds is not spoken at the end of the turn', async () => {
    call.interrupt = true;
    const turn = callTurn();
    await turn.answerEarly(`((mood:happy)) ${ANSWER}`);
    await turn.end();
    expect(call.said).toHaveLength(1);
    expect(testDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant'").all(AGENT)).toHaveLength(1);
  });

  it('a different reply after an interrupted answer is spoken whole', async () => {
    call.interrupt = true;
    const turn = callTurn();
    await turn.answerEarly(ANSWER);
    await turn.end(MORE);
    expect(call.said).toEqual([ANSWER, MORE]);
  });
});
