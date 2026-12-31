// A task whose hand-in was checked and sent back to be redone counts as trouble: the nightly lessons batch holds it,
// with the send-back marked. One approved the first time does not.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', async () => (await import('../../work/done/__tests__/helpers/ladder-world.js')).runtimeMock());

import { decide } from '../../work/done/decide.js';
import { buildRoughTasksBatch } from '../rough-tasks-batch.js';
import { freshBoard, handedIn, stateOf, TASK } from '../../work/done/__tests__/helpers/decision-world.js';

const since = Date.now() - 3_600_000;

beforeEach(() => freshBoard());

describe('a task sent back to be redone', () => {
  it('is in the nightly lessons batch, its send-back marked, also once it was redone and approved', async () => {
    await handedIn();
    expect(decide({ workId: TASK, deciderAgentId: null, verdict: 'send_back', reason: 'the totals are missing' }).kind).toBe('decided');
    expect(stateOf()).toBe('sent_back');
    const text = buildRoughTasksBatch(since, 100_000)?.text;
    expect(text).toContain(`Task ${TASK}: Write the report [sent_back] (rough because: sent_back)`);
    expect(text!.split('\n').filter((l) => l.endsWith('<- friction'))).toEqual([expect.stringContaining('decided')]);

    await handedIn();
    expect(decide({ workId: TASK, deciderAgentId: null, verdict: 'approve', reason: 'the totals are there' }).kind).toBe('decided');
    expect(buildRoughTasksBatch(since, 100_000)?.text).toContain('[done] (rough because: sent_back)');
  });

  it('approved the first time, it is not there', async () => {
    await handedIn();
    expect(decide({ workId: TASK, deciderAgentId: null, verdict: 'approve', reason: 'complete' }).kind).toBe('decided');
    expect(buildRoughTasksBatch(since, 100_000)).toBeNull();
  });
});
