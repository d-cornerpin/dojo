// THE ENGINE'S OWN WAKE-UPS DO NOT RESTART AN AGENT IT PAUSED AFTER ERRORS.
//
// Five errors in two minutes pause the agent. A scheduled run and a background notice are driven here through
// the real scheduler tick and the real notice path: each saves its event and starts no turn, and the pause holds.
// When the agent is idle again the one owed clock starts a turn that serves the saved rows. A person's message
// to the paused agent is not the engine's own wake-up: it starts a turn as today.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

const broadcastSpy = vi.fn();
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: unknown) => broadcastSpy(e), stampPersistedRow: (e: unknown) => e }));
const runV2TurnSpy = vi.fn(async () => undefined);
vi.mock('../v2/loop.js', () => ({ runV2Turn: (...args: unknown[]) => runV2TurnSpy(...args) }));
const sendAlertSpy = vi.fn();
vi.mock('../../services/imessage-bridge.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  sendAlert: (...a: unknown[]) => { sendAlertSpy(...a); return Promise.resolve(); },
}));

const box = await import('../../scheduler/__tests__/helpers/reminders-box.js');
const { db, at, MAIN, checkScheduledTasks, reminder, openRun, OWNER_PHONE } = box;
const { recordError, pausedWords } = await import('../errors.js');
const { tellAgentAndWake } = await import('../wake-with-notice.js');
const { writeAgentStatus } = await import('../agent-status.js');
const { getAgentRuntime } = await import('../runtime.js');
const { processInboundIMessage } = await import('../../services/imessage-inbound.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const status = (): string => (db().prepare('SELECT status FROM agents WHERE id = ?').get(MAIN) as { status: string }).status;
const turnsCount = (): number => (db().prepare('SELECT COUNT(*) AS n FROM turns').get() as { n: number }).n;
const savedRows = (intent: string): number => (db().prepare(
  'SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND origin_intent = ?',
).get(MAIN, intent) as { n: number }).n;
const wakes = (): number => runV2TurnSpy.mock.calls.filter((c) => c[0] === MAIN).length;
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 50));
/** Polls with real timers (the box freezes only the clock): true once `read` holds. */
async function waitUntil(read: () => boolean, tries = 120): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (read()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

describe('an engine wake does not restart an agent paused after errors', () => {
  it('the paused agent takes the run and the notice as saved rows, not a turn; idle again, one owed turn serves them', async () => {
    // Everything is dated from the real now: the engine's own SQL reads the database clock too.
    const base = Date.now();
    at(new Date(base).toISOString());
    const task = await reminder('Water the plants', new Date(base + 90_000).toISOString(), 30);

    // The error loop: five errors in two minutes, and the fifth pauses it.
    for (let i = 0; i < 4; i++) expect(recordError(MAIN)).toBe(false);
    expect(recordError(MAIN)).toBe(true);
    expect(status()).toBe('paused');
    const turnsBefore = turnsCount();

    // A scheduled run comes due: its event is saved, no turn starts, the pause holds.
    at(new Date(base + 95_000).toISOString());
    await checkScheduledTasks();
    await settled();
    expect(openRun(task)).toBeTruthy();
    expect(savedRows('scheduler')).toBe(1);
    expect(wakes(), 'the scheduled run starts no turn on a paused agent').toBe(0);
    expect(turnsCount()).toBe(turnsBefore);
    expect(status()).toBe('paused');

    // A background notice is told: it is saved, no turn starts, the pause holds.
    await tellAgentAndWake({ agentId: MAIN, from: 'the dock', brief: 'the build finished', intent: 'background_command_done' });
    await settled();
    expect(savedRows('background_command_done')).toBe(1);
    expect(wakes(), 'the background notice starts no turn on a paused agent').toBe(0);
    expect(status()).toBe('paused');

    // Idle again: the owed clock starts one turn, and the saved rows stay where they are for it.
    writeAgentStatus(MAIN, 'idle');
    expect(await waitUntil(() => wakes() > 0), 'the owed clock wakes the idle agent').toBe(true);
    expect(wakes()).toBe(1);
    expect(savedRows('scheduler')).toBe(1);
    expect(savedRows('background_command_done')).toBe(1);
  }, 30_000);

  it('a person\'s message to the paused agent still starts a turn, and its card says so', async () => {
    expect(pausedWords(MAIN)).toContain('A message from you starts it again.');
    writeAgentStatus(MAIN, 'paused');
    // The owner's safe-sender record: the door wakes only for a sender it knows.
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
      .run(JSON.stringify([{ address: OWNER_PHONE, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
    const before = wakes();
    const inbound = await processInboundIMessage({ sender: OWNER_PHONE, cleanedText: 'Is the north dock open today?', advanceRowId: null, wakeAgent: true });
    if (inbound.outcome !== 'dispatched') throw new Error('the owner\'s text was taken for a command');
    expect(inbound.wakes, 'the inbound door wakes for a person\'s text').toBe(true);
    await getAgentRuntime().handleMessage(MAIN, '');   // the one wake the poll does over a flagged row
    expect(wakes(), 'an inbound is not the engine waking itself').toBe(before + 1);
  });
});
