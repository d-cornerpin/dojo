// The agent can ask for the background itself: `background: true` hands the command over as soon as
// it has started, the call answers at once, and the Dojo wakes the agent with the result when the
// command ends. Without the flag the call waits for the command, as before.
//
// Driven through the real tool door; the command waits on its own sleep, so nothing here bets on more
// than the sleep it asks for. Each case checks the change in the shared rows, not an absolute number.
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { text } = await scratchDojo('asked-bg');
const { getDb } = await import('../../../db/connection.js');

beforeAll(() => {
  getDb().prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`).run(MAIN);
});

const shell = (args: Record<string, unknown>): Promise<string> => text(MAIN, 'shell', { timeout: 60_000, ...args });
const waitFor = async (pred: () => boolean): Promise<void> => { while (!pred()) await new Promise((r) => setTimeout(r, 20)); };
const engineEvents = (intent: string): string[] => (getDb().prepare(
  'SELECT content FROM messages WHERE agent_id = ? AND origin_intent = ? ORDER BY seq',
).all(MAIN, intent) as Array<{ content: string }>).map((r) => r.content);
/** Hand-offs whose end and saved result are both on the record (the turn's ledger then takes them off). */
const settledRows = (): number => (getDb().prepare('SELECT COUNT(*) AS n FROM background_commands WHERE exit_status IS NOT NULL AND result_saved = 1').get() as { n: number }).n;
/** Commands the engine still owns as this agent's background jobs. */
const handOffRows = (): number => (getDb().prepare('SELECT COUNT(*) AS n FROM background_commands').get() as { n: number }).n;

describe('the agent can send a command to the background on purpose', () => {
  it('background: true answers before the command ends, and its result wakes the agent once', async () => {
    const started = Date.now();
    const wakes = engineEvents('background_command_done').length;
    const before = handOffRows();
    const settled = settledRows();
    const answer = await shell({ script: 'sleep 1; echo built', background: true });
    expect(Date.now() - started).toBeLessThan(900);           // the call did not wait for the sleep
    expect(answer).not.toContain('[Engine warning');       // the door accepts the argument
    expect(answer).toContain('as you asked');
    expect(answer).toContain('pid ');
    expect(handOffRows()).toBe(before + 1);                            // the running command is on the record
    await waitFor(() => engineEvents('background_command_done').length > wakes);
    expect(engineEvents('background_command_done')).toHaveLength(wakes + 1);
    expect(engineEvents('background_command_done')[wakes]).toContain('built');
    await waitFor(() => settledRows() === settled + 1);    // settled once the result is saved
  });

  it('background: false, and no background at all, answer inline and wake nobody', async () => {
    const wakes = engineEvents('background_command_done').length;
    expect(await shell({ script: 'sleep 1; echo built', background: false })).toBe('stdout:\nbuilt');
    expect(await shell({ script: 'sleep 1; echo built' })).toBe('stdout:\nbuilt');
    expect(engineEvents('background_command_done')).toHaveLength(wakes);
  });

  it('a command that never started answers with its failure at once, not as moved to the background', async () => {
    const wakes = engineEvents('background_command_done').length;
    const before = handOffRows();
    const answer = await text(MAIN, 'exec', { timeout: 60_000, argv: ['no-such-program-xyz'], background: true });
    expect(answer).toContain('command not found');
    expect(answer).not.toContain('as you asked');
    expect(handOffRows()).toBe(before);
    await new Promise((r) => setTimeout(r, 300));
    expect(engineEvents('background_command_done')).toHaveLength(wakes);
  });
});
