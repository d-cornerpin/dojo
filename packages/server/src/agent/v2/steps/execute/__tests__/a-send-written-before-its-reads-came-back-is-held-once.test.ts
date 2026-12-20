// A helper's send to a person, or its hand-in, that the model asked for in the same answer as reads before it is held
// once with the reason; the same call then goes. The main agent is not held. The shared set-up lives in ./helpers/stop-scenario.ts.
import { describe, it, expect, vi } from 'vitest';
import type { ToolCall } from '@dojo/shared';
import { runExecute } from '../index.js';
import '../../../../tools/definitions.js';   // registers which tools are reads
import { ctxFor, executeToolSpy, freshState } from './helpers/stop-scenario.js';

vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));
vi.mock('../../../loop.js', async () => (await import('./helpers/stop-scenario.js')).loopMock());

const HELPER = 'reads-first-helper';
const MAIN = 'primary';   // the main agent's id when the config table names none
let made = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `tc-${made += 1}`, name, arguments: args });
const search = (): ToolCall => call('web_search', { query: `question ${made}` });
const text = (): ToolCall => call('imessage_send', { recipient: '+13035550111', message: 'The shop opens at nine.' });
// Every call that reaches the tool door "runs": its result names its own call id.
executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => ({ toolCallId: tc.id, name: tc.name, content: `ran ${tc.id}`, isError: false }));

/** One model answer run through the execute step: each call's result text, by call id. */
async function answer(agentId: string, toolCalls: ToolCall[], seen = new Set<string>()): Promise<Map<string, string>> {
  const out = await runExecute(freshState(agentId), ctxFor(agentId, toolCalls, seen));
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
