// A read and a command refused under one reason text are two walls, not two of the same wall: the count that
// tells a helper's maker compares the kind of action the audit row stores, not just the reason.
import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// A null scope gives the helper the default scope: it reads only under /tmp.
const { run, blocked } = await scratchDojo('two-walls', {}, null);
const { getDb } = await import('../../../db/connection.js');

type Notice = { content: string; origin_intent: string | null };
/** The notices about a refused helper that this agent holds. */
const notices = (agentId: string): Notice[] => getDb().prepare(
  "SELECT content, origin_intent FROM messages WHERE agent_id = ? AND lane = 'events' AND content LIKE '%was refused%' ORDER BY seq",
).all(agentId) as Notice[];
/** One read outside the helper's folders: the engine refuses it. */
const refusedRead = async (agentId: string, file: string): Promise<void> => {
  expect(blocked(await run(agentId, 'file_read', { path: file }))).toBe(true);
};

describe('a read and a command refused for one reason are two walls', () => {
  it('a read and a command refused under one reason do not make the twice count; two reads do', async () => {
    const before = notices(MAIN).length;
    await refusedRead(HELPER, '/etc/hosts');
    // Stand in a command refused with the same reason in place of the read that happened.
    getDb().prepare("UPDATE audit_log SET action_type = 'exec' WHERE agent_id = ?").run(HELPER);
    await refusedRead(HELPER, '/etc/hosts');
    expect(notices(MAIN)).toHaveLength(before);
    await refusedRead(HELPER, '/etc/hosts');
    const told = notices(MAIN);
    expect(told).toHaveLength(before + 1);
    expect(told[told.length - 1].content).toContain('was refused file_read twice for the same reason.');
  });
});

describe('a refused shell command', () => {
  it('is stored as a command, not as any other tool call', async () => {
    expect(blocked(await run(HELPER, 'shell', { script: 'cat ~/.dojo/secrets.yaml' }))).toBe(true);
    const row = getDb().prepare("SELECT action_type FROM audit_log WHERE agent_id = ? AND result = 'denied' ORDER BY rowid DESC LIMIT 1").get(HELPER);
    expect(row).toEqual({ action_type: 'exec' });
  });
});
