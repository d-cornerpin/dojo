// Every repair the Healer's soul teaches is a tool the engine offers the Healer and lets it run on a
// helper, and a permanent agent stays out of the Healer's reach.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN, HELPER, HEALER } = await import('./scratch-dojo.js');
const { run, blocked } = await scratchDojo('healer-repairs');
const { getSoulContent } = await import('../../../prompt/assembler.js');
const { getFilteredTools } = await import('../surface.js');
const { getDb } = await import('../../../db/connection.js');

/** The tools named at the start of each line of the soul's repair examples. */
function taughtRepairs(): string[] {
  const section = getSoulContent(HEALER).split('# Making a Repair')[1]?.split('\n# ')[0] ?? '';
  const block = section.split('```')[1] ?? '';
  return [...block.matchAll(/^(\w+)\(/gm)].map((m) => m[1]);
}

describe('the Healer is taught only repairs it can make', () => {
  it('the soul teaches repairs, and each one is on the Healer\'s tool surface', () => {
    const taught = taughtRepairs();
    expect(taught.length).toBeGreaterThan(0);
    const offered = new Set(getFilteredTools(HEALER).map((t) => t.name));
    expect(taught.filter((name) => !offered.has(name))).toEqual([]);
  });

  it('the Healer resets a broken helper\'s session through the tool door', async () => {
    expect(blocked(await run(HEALER, 'reset_session', { agent_id: HELPER }))).toBe(false);
  });

  it('the Healer resumes a schedule through the tool door without a permission refusal', async () => {
    expect(blocked(await run(HEALER, 'work_schedule', { action: 'resume', task_id: 'task-missing' }))).toBe(false);
  });

  it('the main agent stays out of the Healer\'s reach', async () => {
    await run(HEALER, 'kill_agent', { agent_id: MAIN });
    expect(getDb().prepare('SELECT status FROM agents WHERE id = ?').get(MAIN)).toEqual({ status: 'idle' });
  });
});
