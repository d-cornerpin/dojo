// A helper that ends "blocked" closes none of its tasks: each working one is held with what it waits for, a task already
// on hold keeps its own reason, and all go to its maker. Everybody watching is told that it ended.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const frames = vi.hoisted(() => [] as Array<{ type: string; agentId?: string; status?: string }>);
vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: never) => { frames.push(e); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../browser.js', () => ({ closeSession: async () => {} }));
vi.mock('../../vault/archive.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), archiveAgentConversation: () => null }));

import { completeAgent } from '../spawner.js';
import { setHold } from '../../work/done/hold.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { workingTask } from '../../work/done/__tests__/helpers/ladder-world.js';
import { freshBoard, MAIN, WORKER as HELPER, TASK } from '../../work/done/__tests__/helpers/decision-world.js';

const row = (id: string) => doneDb().prepare('SELECT state, agent_id, hold_kind, hold_reason FROM work WHERE id = ?').get(id);
const ended = () => frames.filter((f) => f.agentId === HELPER && (f.type === 'agent:terminated' || f.type === 'agent:status')).map((f) => f.status ?? f.type);

beforeEach(() => {
  freshBoard();
  doneDb().prepare("UPDATE agents SET status = 'working', parent_agent = ?, classification = 'apprentice' WHERE id = ?").run(MAIN, HELPER);
  workingTask('step-1', HELPER, 'Read the first ledger');
  workingTask('step-2', HELPER, 'Read the second ledger');
  setHold('step-2', 'paused', 'the export is corrupt', HELPER);
  frames.length = 0;
});

describe('a helper that ends blocked leaves its tasks on hold', () => {
  it('its three tasks go to its maker, held, each with the right reason, and it is announced as ended', async () => {
    await completeAgent(HELPER, 'blocked', '\nThe bank login needs a code.\nMore follows.');
    const waits = { state: 'claimed', agent_id: MAIN, hold_kind: 'blocked', hold_reason: 'The bank login needs a code.' };
    expect(row(TASK)).toEqual(waits);
    expect(row('step-1')).toEqual(waits);
    expect(row('step-2')).toEqual({ state: 'claimed', agent_id: MAIN, hold_kind: 'paused', hold_reason: 'the export is corrupt' });
    expect(ended()).toEqual(['terminated', 'agent:terminated']);
  });

  it('a helper that stays keeps its held tasks and is not announced as ended', async () => {
    doneDb().prepare(`UPDATE agents SET config = '{"persist":true}' WHERE id = ?`).run(HELPER);
    await completeAgent(HELPER, 'blocked', 'The bank login needs a code.');
    expect(row('step-1')).toMatchObject({ state: 'claimed', agent_id: HELPER, hold_kind: 'blocked' });
    expect(ended().at(-1)).toBe('idle');
    expect(ended()).not.toContain('agent:terminated');
  });
});
