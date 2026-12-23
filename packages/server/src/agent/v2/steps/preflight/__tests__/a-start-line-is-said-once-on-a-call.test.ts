// ════════════════════════════════════════════════════════════════════════════════════════
// A START LINE IS SAID ONCE ON A CALL.
//
// A turn a caller's message started is spoken to the call as the model writes it: the model
// loop hands every part of the answer to the call before it leaves its attempts, and
// `phoneStreamSaid` holds one promise per part, true when the caller got its sound. When the
// engine's own checks then deliver that same line as a start line, queuing it again makes the
// caller hear it twice. So the phone arm answers the question one way for one kind of turn:
// a turn spoken as it was written has handed the line over already (it was heard when one
// part was); a continued job's turn was never streamed, so its line is spoken here, once.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, vi } from 'vitest';

const call = vi.hoisted(() => ({ said: [] as string[] }));
vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../../../twilio/call-session.js', () => ({
  getCallSession: () => ({
    isEnded: () => false,
    getSpeechGeneration: () => 0,
    queueAgentSay: async (text: string) => { call.said.push(text); return true; },
  }),
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { START_ACK_ORIGIN_INTENT } from '../../../../../memory/message-store.js';
import { runTurnClosures } from '../turn-closures.js';
import { freshReplyDb, testDb, AGENT } from '../../../__tests__/helpers/reply-sender.js';

/** The start line as the turn delivers it to a caller, with the streaming state the model loop left behind. */
async function startLine(phoneStreamCallSid: string | null, phoneStreamSaid: Promise<boolean>[]): Promise<void> {
  const turnCtx = {
    root: { kind: 'ask', id: 'ask-1', sourceMessageId: 'm-1', conversationId: 'conv-1' },
    state: { inboundContext: { phoneCallSid: 'CA1', phoneFromNumber: '+12025550118' } },
    phoneStreamCallSid, phoneStreamSaid,
  };
  const counterparty = { kind: 'user', name: 'Householder', relation: 'owner', channel: 'phone', senderId: '+12025550118', threadId: null, senderIsAgent: false };
  const { deliverEngineUserAck } = runTurnClosures(turnCtx as never, { agentId: AGENT } as never, { terminalAnswerRowId: null } as never, {
    counterparty: counterparty as never, chosenConvKey: 'phone', chosenConversationId: 'conv-1', turnNumber: 9, revertTriggerStampOnAbort: () => {},
  });
  await deliverEngineUserAck('Let me check that.', START_ACK_ORIGIN_INTENT, null, 'agent-text');
}

const markers = (): string[] => (testDb().prepare("SELECT content FROM messages WHERE role = 'system' ORDER BY rowid").all() as Array<{ content: string }>).map((r) => r.content);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  freshReplyDb(runMigrations);
  call.said = [];
});

describe('the phone start line: the caller hears it once, whichever way the turn speaks', () => {
  it('a turn spoken as it was written queues nothing, and one heard part is the caller hearing it', async () => {
    await startLine('CA1', [Promise.resolve(true)]);
    expect(call.said).toEqual([]);
    expect(markers().at(-1)).toContain('phone call to');
    expect(markers().at(-1)).not.toContain('not delivered');
  });

  it('when no handed-over part reached the caller the pill says so, and nothing is queued again', async () => {
    await startLine('CA1', [Promise.resolve(false)]);
    expect(call.said).toEqual([]);
    expect(markers().at(-1)).toContain('not delivered');
  });

  it('a continued job was never streamed, so its line is spoken once here', async () => {
    await startLine(null, []);
    expect(call.said).toEqual(['Let me check that.']);
  });
});
