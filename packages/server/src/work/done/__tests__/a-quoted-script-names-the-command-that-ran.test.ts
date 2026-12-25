// A command run as ["sh","-c",script] is recorded joined by spaces; the worker who names it with the script
// quoted names that run, and no other command.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, stateOf, WORKER, TASK } from './helpers/decision-world.js';
import { auditLog } from '../../../agent/tools/util.js';
import { resolveArgvArg } from '../../../agent/brokers/resolve.js';

/** The row the exec door writes for this argv. */
function ran(argv: string[]): void {
  const resolved = resolveArgvArg(argv);
  if (!resolved.ok) throw new Error(resolved.reason);
  auditLog(WORKER, 'exec', resolved.value.display, 'success', 'ok');
}
const handIn = (ref: string) => call(WORKER, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'command', ref }], note: 'checked' });

describe('a quoted script names the command that ran', () => {
  it.each(['sh -c "echo \\"a b\\" | wc -w"', "sh -c 'echo \"a b\" | wc -w'", 'sh -c echo "a b" | wc -w'])('accepts %s', async (ref) => {
    freshBoard();
    ran(['sh', '-c', 'echo "a b" | wc -w']);
    const r = await handIn(ref);
    expect(r.isError, r.content).toBe(false);
    expect(stateOf()).toBe('handed_in');
  });

  it.each(['sh -c "echo a b | wc -w"', 'sh -c "echo \\"ab\\" | wc -w"', 'bash -c "echo \\"a b\\" | wc -w"'])('refuses %s, which did not run', async (ref) => {
    freshBoard();
    ran(['sh', '-c', 'echo "a b" | wc -w']);
    const r = await handIn(ref);
    expect(r.content).toContain('is not a command the worker ran');
    expect(stateOf()).toBe('claimed');
  });
});
