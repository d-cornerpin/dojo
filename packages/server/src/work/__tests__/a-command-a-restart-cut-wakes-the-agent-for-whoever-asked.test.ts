// A restart cuts a background command. When a person's answered request started it, the agent is woken once to tell them;
// a request that is served again, or a command nobody asked for, gets a quiet notice.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const woken: string[] = [];
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async (id: string) => { woken.push(id); } }) }));

import { runMigrations } from '../../db/migrations.js';
import { recordHandOff, tellAgentsOfCommandsCutByRestart } from '../../agent/background-commands.js';
import { freshReplyDb, testDb, AGENT, PERSON } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { textFrom } from '../../agent/v2/__tests__/helpers/parked-agent.js';
import { contactAsks, servedBy, turnEnds } from './helpers/a-request-handed-back.js';

beforeEach(() => { woken.length = 0; freshReplyDb(runMigrations); });

/** A turn starts commands in the background and ends; the request it served, when it had one, then stands at `state`. */
function turnLeavesCommands(state = 'done', ...calls: string[]): void {
  testDb().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES (?, 1, datetime('now'), 0)").run(AGENT);
  for (const callId of calls.length ? calls : ['call-1']) recordHandOff({ agentId: AGENT, pid: 4321, what: 'npm run build', startedAt: Date.now(), callId });
  turnEnds(1, 'answered');
  testDb().prepare("INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, outcome) VALUES ('answer', ?, 1, 'dashboard', 'dashboard', 'delivered')").run(AGENT);
  testDb().prepare("UPDATE work SET state = @state, closed_at = CASE WHEN @state = 'open' THEN NULL ELSE 1 END, result_delivery_id = 'answer' WHERE kind = 'ask'").run({ state });
}
const notices = async (): Promise<Array<{ intent: string; content: string }>> => {
  await tellAgentsOfCommandsCutByRestart();
  await new Promise((r) => setTimeout(r, 50));
  return testDb().prepare("SELECT origin_intent AS intent, content FROM messages WHERE content LIKE '%Dojo restart%' ORDER BY rowid").all() as Array<{ intent: string; content: string }>;
};

describe('a command a restart cut', () => {
  it('wakes the agent when an answered request started it', async () => {
    contactAsks('m-1'); servedBy('m-1', 1); turnLeavesCommands();
    const [notice, ...more] = await notices();
    expect([notice.intent, more.length, woken]).toEqual(['background_command_done', 0, [AGENT]]);
    expect(notice.content).toContain('write it as your reply');
  });

  it('wakes the agent once for several commands of one request', async () => {
    contactAsks('m-1'); servedBy('m-1', 1); turnLeavesCommands('done', 'call-1', 'call-2', 'call-3');
    expect([(await notices()).map((n) => n.intent), woken]).toEqual([['agent_notice', 'agent_notice', 'background_command_done'], [AGENT]]);
  });

  it.each(['open', 'abandoned'])('gives a quiet notice when the request is %s', async (state) => {
    contactAsks('m-1'); servedBy('m-1', 1); turnLeavesCommands(state);
    expect([(await notices()).map((n) => n.intent), woken]).toEqual([['agent_notice'], []]);
  });

  it('says how to reach a person who asked by iMessage, and that a reply does not reach one who wrote a mail', async () => {
    textFrom('m-1', PERSON, { relation: 'known_contact' }); servedBy('m-1', 1); turnLeavesCommands();
    expect((await notices())[0].content).toContain(`imessage_send with recipient="${PERSON}"`);
    freshReplyDb(runMigrations);
    textFrom('m-1', PERSON, { relation: 'known_contact' }, 'email'); servedBy('m-1', 1); turnLeavesCommands();
    expect((await notices())[0].content).toContain('They asked by email: your written reply does NOT reach them there');
  });

  it('stays on record, and wakes nobody, when its notice could not be saved; the next start tells it', async () => {
    contactAsks('m-1'); servedBy('m-1', 1); turnLeavesCommands();
    testDb().exec("CREATE TRIGGER refuse BEFORE INSERT ON messages WHEN NEW.origin_intent = 'background_command_done' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect([await notices(), woken]).toEqual([[], []]);
    testDb().exec('DROP TRIGGER refuse');
    expect([(await notices()).map((n) => n.intent), woken]).toEqual([['background_command_done'], [AGENT]]);
  });

  it('waits for the next turn when nobody asked for it', async () => {
    turnLeavesCommands();
    expect([(await notices()).map((n) => n.intent), woken]).toEqual([['agent_notice'], []]);
  });
});
