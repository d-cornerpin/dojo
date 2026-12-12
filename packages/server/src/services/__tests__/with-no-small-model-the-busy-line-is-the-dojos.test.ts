// With no small model to write one, the busy line is the Dojo's own: it starts "Dojo:", is not first person, and
// the agent is told the exact text and recipient on its next turn. It is due for a running turn that has already
// started a tool (the agent is demonstrably deep in work); the turn's own age decides nothing, so a turn that has
// started no tool never gets the line, however long it has run.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
const noticeMock = vi.hoisted(() => vi.fn());
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: runMock,
}));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: noticeMock }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { activeRuns, agentStartTimes } from '../../agent/shared-state.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { maybeSendBusyAck } from '../imessage-bridge.js';

const OWNER = '+12025550198';
const AGENT = getPrimaryAgentId();
const CONVERSATION = 'conv-busy-line';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
});
beforeEach(() => {
  runMock.mockClear();
  noticeMock.mockClear();
  activeRuns.add(AGENT);
  agentStartTimes.set(AGENT, Date.now());
});
afterEach(() => {
  activeRuns.delete(AGENT);
  agentStartTimes.delete(AGENT);
  endTurnContext(AGENT);
});

describe('the busy auto-reply', () => {
  it('starts "Dojo:", is not first person, and the agent is told the exact text and recipient', async () => {
    // A running turn whose first tool has started: the agent cannot answer the new text yet.
    openTurnContext(AGENT).anyToolStartedThisTurn = true;
    maybeSendBusyAck(AGENT, OWNER, CONVERSATION, ['hi']);
    await vi.waitFor(() => expect(runMock).toHaveBeenCalled());
    const sent = JSON.stringify(runMock.mock.calls[0]);
    expect(sent).toContain('Dojo: ');
    expect(sent).not.toContain('On it. I am');
    await vi.waitFor(() => expect(noticeMock).toHaveBeenCalledTimes(1));
    const n = noticeMock.mock.calls[0][0];
    expect(n.toAgentId).toBe(AGENT);
    expect(n.brief).toContain('Dojo: ');
    expect(n.brief).toContain(OWNER);
  });

  it('is not sent for a turn that has started no tool, however long it has run', async () => {
    // The line is earned by a tool the turn has started, never by its age: a two-minute turn with no tool gets nothing.
    agentStartTimes.set(AGENT, Date.now() - 120_000);
    openTurnContext(AGENT).anyToolStartedThisTurn = false;
    maybeSendBusyAck(AGENT, OWNER, CONVERSATION, ['hi']);
    // Settle any send the old rule might have started (the same wait the other busy-line test uses for absence).
    await new Promise((r) => setTimeout(r, 50));
    expect(runMock).not.toHaveBeenCalled();
    expect(noticeMock).not.toHaveBeenCalled();
  });
});
