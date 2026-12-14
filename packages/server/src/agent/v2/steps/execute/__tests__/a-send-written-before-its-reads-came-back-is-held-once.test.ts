// A helper's send to a person, or its hand-in, that the model asked for in the same answer as reads before it is held
// once with the reason; the same call then goes. The main agent is not held.
import { describe, it, expect, vi } from 'vitest';
import type { ToolCall } from '@dojo/shared';
import { advance, initState } from '../../../state.js';
import { runExecute, EXECUTE_PHASE, type ExecuteContext } from '../index.js';
import '../../../../tools/definitions.js';   // registers which tools are reads

vi.mock('../../../../tools/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../tools/index.js')>('../../../../tools/index.js');
  const { classifyToolResult } = await vi.importActual<typeof import('../../../../tool-outcome.js')>('../../../../tool-outcome.js');
  // Every call that reaches the tool door "runs": its result names its own call id.
  const executeTool = async (_agentId: string, tc: ToolCall) => classifyToolResult({ toolCallId: tc.id, name: tc.name, content: `ran ${tc.id}`, isError: false });
  return { ...actual, executeTool, getFilteredTools: () => [] };
});
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../../permissions.js', () => ({ getAgentPermissions: () => ({}) }));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../attempt-record.js', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), recordToolOutcome: () => 0 }));

const emptyStmt = { all: () => [], get: () => undefined, run: () => ({ changes: 0 }) };
const fakeDb = { prepare: () => emptyStmt, exec: () => undefined,
  transaction: (fn: (...a: unknown[]) => unknown) => (...a: unknown[]) => fn(...a) } as unknown as ExecuteContext['db'];
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => fakeDb }));

const HELPER = 'reads-first-helper';
const MAIN = 'primary';   // the main agent's id when the config table names none
let made = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `tc-${made += 1}`, name, arguments: args });
const search = (): ToolCall => call('web_search', { query: `question ${made}` });
const text = (): ToolCall => call('imessage_send', { recipient: '+13035550111', message: 'The shop opens at nine.' });

/** One model answer run through the execute step: each call's result text, by call id. */
async function answer(agentId: string, toolCalls: ToolCall[], seen = new Set<string>()): Promise<Map<string, string>> {
  const state = advance(initState({ agentId, turnNumber: 7, lastUserMessageContent: null } as never), { phase: EXECUTE_PHASE, loopCount: 2 });
  const out = await runExecute(state, {
    agentId, turnNumber: 7, db: fakeDb,
    turnCtx: { agentId, convKey: 'ck-1', conversationId: 'conv-1', servedWork: undefined, toolPhaseEndedByRepeats: false, anyToolStartedThisTurn: false, refusedOnceSigs: seen },
    agent: { id: agentId, name: null }, counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard' },
    chosenConvKey: 'ck-1', hasUnansweredUser: true, triggerRow: null, triggerWorkId: null, triggerConversationId: null,
    turnStartedAt: new Date().toISOString(), persistRoutingMarker: () => undefined,
    engineStartAckDeliveredThisTurn: false, deferredDeliveredByAck: false,
    startAckArmed: false, startAckArmedAtMs: Date.now(), fireStartAckIfOwed: async () => undefined,
    result: { content: '', toolCalls, inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' },
    messageId: 'msg-1', persistedContent: null, interAgentTurn: false, hasXmlFallbackTools: false,
    effectiveModelIdForPersist: 'test-model', engineStartAckAfterMs: 20000,
  } as unknown as ExecuteContext);
  return new Map(out.state.toolResults.map((r) => [r.toolCallId, r.content]));
}

describe('a send written before its reads came back is held once', () => {
  it('a helper: two searches and a text in one answer: the searches run, the text is held with the reason; the same text then goes', async () => {
    const seen = new Set<string>();
    const [a, b, send] = [search(), search(), text()];
    const first = await answer(HELPER, [a, b, send], seen);
    expect(first.get(a.id)).toContain(`ran ${a.id}`);
    expect(first.get(b.id)).toContain(`ran ${b.id}`);
    expect(first.get(send.id)).toBe('[Engine: nothing ran] Not sent. It was written in the same step as 2 reads whose results you had not '
      + 'seen yet; read those results above first. If it should go as it is, repeat the exact same call now and it will go.');
    const again = text();
    expect((await answer(HELPER, [search(), again], seen)).get(again.id)).toContain(`ran ${again.id}`);
  });

  it('the main agent: a text behind two searches goes at once', async () => {
    const send = text();
    expect((await answer(MAIN, [search(), search(), send])).get(send.id)).toContain(`ran ${send.id}`);
  });

  it('a helper: a text alone goes at once', async () => {
    const send = text();
    expect((await answer(HELPER, [send])).get(send.id)).toContain(`ran ${send.id}`);
  });

  it('a helper: a text asked for before the reads of the same answer goes at once', async () => {
    const send = text();
    expect((await answer(HELPER, [send, search(), search()])).get(send.id)).toContain(`ran ${send.id}`);
  });

  it('a helper: a message to another agent behind a read goes at once (it is not a message to a person)', async () => {
    const toAgent = call('send_to_agent', { agent: 'Librarian', intent: 'FYI', payload: 'The shop opens at nine.' });
    expect((await answer(HELPER, [search(), toAgent])).get(toAgent.id)).toContain(`ran ${toAgent.id}`);
  });

  it('a helper: a hand-in behind one read is held once with the reason; the same hand-in then goes', async () => {
    const seen = new Set<string>();
    const handIn = (): ToolCall => call('work_update', { action: 'hand_in', task_id: 'task-1', proof: 'The list is in the file.' });
    const first = handIn();
    expect((await answer(HELPER, [search(), first], seen)).get(first.id)).toBe('[Engine: nothing ran] Not handed in. It was written in the same '
      + 'step as a read whose result you had not seen yet; read that result above first. If it should go as it is, repeat the exact same call '
      + 'now and it will be handed in.');
    const again = handIn();
    expect((await answer(HELPER, [search(), again], seen)).get(again.id)).toContain(`ran ${again.id}`);
  });
});
