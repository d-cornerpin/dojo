// What became of a text is told the way the door recorded it. A send whose helper stopped answering is not a send
// that certainly failed: the text may already have gone, so a repeat try looks in Messages first and the text is
// never handed over another way. The two doors that tell someone
// what became of a text are driven for real: the agent's own imessage_send tool, and the busy reply. The Messages
// program is a stand-in that ends at its limit, as in `a-timed-out-imessage-text-is-told-apart-from-a-failed-one`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The helper is a stand-in: getImsgPath points where the test says, and every run is this one mock.
const imsg = vi.hoisted(() => ({ path: '/stand-in/imsg' }));
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => imsg.path,
  runMessagesProgram: runMock,
}));

// The agent's awareness notes are captured, never posted.
const noticeMock = vi.hoisted(() => vi.fn());
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: noticeMock }));

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

// The iMessage tool first: it must bind to the faked bridge status before the bridge's own imports reach it.
import '../../agent/tools/cat/comms.js';
import { executeTool, toolResultOf } from '../../agent/tools/index.js';
import { runMigrations } from '../../db/migrations.js';
import { maybeSendBusyAck } from '../imessage-busy-line.js';
import { imsgRebuilt } from '../imessage-health.js';
import { activeRuns, agentStartTimes } from '../../agent/shared-state.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { freshReplyDb, testDb, AGENT, PERSON } from '../../agent/v2/__tests__/helpers/reply-sender.js';

const TEXT = 'The roof quote is ready.';
const TIMED_OUT = 'the iMessage helper timed out';
const MAY_HAVE_GONE = 'may already have gone';
const NOT_SENT_AGAIN = 'not sent again';
const EVERY_PATH = 'every iMessage path failed';

const send = async (args: Record<string, unknown>) => toolResultOf(await executeTool(AGENT, {
  id: 'call-imessage-send', name: 'imessage_send', arguments: args,
}));
const lastRow = (): { tool: string; outcome: string; detail: string | null } => testDb().prepare(
  'SELECT tool, outcome, detail FROM deliveries ORDER BY rowid DESC LIMIT 1',
).get() as never;
/** The words the agent was told, from the awareness note the Dojo posted. */
const told = (): string => (noticeMock.mock.calls[noticeMock.mock.calls.length - 1][0] as { brief: string }).brief;

/** The helper stopped answering: the text may already have reached Messages, so a repeat try looks there first,
 *  and the text is never handed over another way. */
const helperEndsAtItsLimit = (): void => {
  runMock.mockImplementation(async () => {
    throw Object.assign(new Error('/stand-in/imsg failed (timed out after 15000 ms)'), { timedOut: true });
  });
};
/** Every path is broken: the text certainly did not go. */
const everyPathFails = (): void => {
  runMock.mockImplementation(async () => { throw new Error('/stand-in/imsg failed (exit 133)'); });
};

/** The busy reply, off the poll's clock: waits for the turn's running state and a tool that started. Under the
 *  fake clock there is no real clock to wait on, so each step is moved by hand: one tick starts the first try,
 *  then a minute for every wait before a repeat try. */
async function busyReplyToAPerson(movedClock = false): Promise<void> {
  noticeMock.mockClear();
  maybeSendBusyAck(AGENT, PERSON, null, ['any word at all']);
  if (!movedClock) { await vi.waitFor(() => expect(noticeMock).toHaveBeenCalled()); return; }
  for (let moved = 0; moved < 6 && noticeMock.mock.calls.length === 0; moved++) {
    await vi.advanceTimersByTimeAsync(moved === 0 ? 1 : 60_000);
  }
  expect(noticeMock, 'the busy line was told what became of it').toHaveBeenCalled();
}

// Each turn of this file must start at its own clock: the busy line is one per sender per running turn.
let turnAge = 0;

beforeEach(() => {
  freshReplyDb(runMigrations);
  imsgRebuilt();
  runMock.mockReset();
  noticeMock.mockClear();
  turnAge += 1_000;
  activeRuns.add(AGENT);
  agentStartTimes.set(AGENT, Date.now() - 60_000 + turnAge);
  endTurnContext(AGENT);
  openTurnContext(AGENT).anyToolStartedThisTurn = true;
});

afterEach(() => {
  endTurnContext(AGENT);
  activeRuns.delete(AGENT);
  agentStartTimes.delete(AGENT);
});

describe('a timed-out iMessage text is told as a text that may already have gone', () => {
  it('the agent\'s own send tool says the text may already have gone, and never says nothing went out', async () => {
    helperEndsAtItsLimit();
    // Every minute's wait before a repeat try is a plain timer: the fake clock moves it, the telling stands.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = send({ recipient: PERSON, message: TEXT });
      await vi.advanceTimersByTimeAsync(1);      // the first try ends at its limit and starts the wait
      await vi.advanceTimersByTimeAsync(60_000); // the minute before the second try, Messages having not got the text
      await vi.advanceTimersByTimeAsync(60_000); // the minute before the third
      const r = await pending;
      expect(r.isError, 'an unconfirmed send is never a sent one').toBe(true);
      expect(r.content).toContain(MAY_HAVE_GONE);
      expect(r.content).toContain(NOT_SENT_AGAIN);
      expect(r.content, 'the words must not swear the text did not go').not.toContain('nothing went out');
      expect(runMock, 'a timed-out text is tried three times, never sent another way').toHaveBeenCalledTimes(3);
      expect(lastRow()).toMatchObject({ tool: 'imessage_send', outcome: 'failed' });
      expect(lastRow().detail).toContain(TIMED_OUT);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('the busy reply says the line may already have gone, and never swears the person did not get it', async () => {
    helperEndsAtItsLimit();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await busyReplyToAPerson(true);
      expect(told()).toContain(MAY_HAVE_GONE);
      expect(told()).toContain(NOT_SENT_AGAIN);
      expect(told(), 'the words must not swear the line did not go').not.toContain('did NOT get it');
      expect(runMock, 'a timed-out line is tried three times, never sent another way').toHaveBeenCalledTimes(3);
      expect(lastRow()).toMatchObject({ tool: 'busy-ack', outcome: 'failed' });
      expect(lastRow().detail).toContain(TIMED_OUT);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('the agent\'s own send tool still swears a plain failure did not go', async () => {
    everyPathFails();
    const r = await send({ recipient: PERSON, message: TEXT });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('nothing went out');
    expect(r.content).not.toContain(MAY_HAVE_GONE);
    expect(lastRow()).toMatchObject({ tool: 'imessage_send', outcome: 'failed' });
    expect(lastRow().detail).toContain(EVERY_PATH);
  });

  it('the busy reply still swears a plain failure did not go', async () => {
    everyPathFails();
    await busyReplyToAPerson();
    expect(told()).toContain('the send FAILED and they did NOT get it');
    expect(told()).not.toContain(MAY_HAVE_GONE);
    expect(lastRow()).toMatchObject({ tool: 'busy-ack', outcome: 'failed' });
    expect(lastRow().detail).toContain(EVERY_PATH);
  });
});
