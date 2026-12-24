// A task one agent opens for another belongs to the request its maker is serving, never to the one its holder happens to be answering.
import { it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { linkedTaskOf } = await import('../ask-settlement.js');

const HELPER = 'agent-helper';
beforeAll(() => {
  box.openBox();
  box.db().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'helper', 'idle', '{}', 'ronin')").run(HELPER);
});
afterAll(() => { [box.MAIN, HELPER].forEach(endTurnContext); box.closeBox(); });

const inTurn = (agent: string, n: number, rootKind: string, rootId: string): void => {
  box.db().prepare("INSERT INTO turns (agent_id, turn_number, root_kind, root_id, started_at, answered) VALUES (?, ?, ?, ?, datetime('now', '-5 seconds'), 0)").run(agent, n, rootKind, rootId);
  openTurnContext(agent).turnNumber = n;
};

it('the holder\'s request is not tied to a task another agent gives it', async () => {
  inTurn(box.MAIN, 1, 'engine', 'a-wake');
  inTurn(HELPER, 4, 'ask', 'msg-of-a-person');
  const made = await box.call('work_open', { kind: 'task', title: 'Tidy the notes', goal: 'the notes are tidy', assigned_to: HELPER });
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  expect(box.db().prepare('SELECT source_message_id, agent_id FROM work WHERE id = ?').get(id)).toEqual({ source_message_id: null, agent_id: HELPER });
  expect(linkedTaskOf(HELPER, 'msg-of-a-person')).toBeNull();
});
