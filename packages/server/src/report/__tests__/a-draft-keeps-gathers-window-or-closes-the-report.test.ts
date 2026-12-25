// `draft` resolves the window from the moment `gather` ran, however late it comes. When that window is lost, the
// unfinished report is closed instead of being listed as one that can still be finished.
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

vi.mock('../gather.js', async (orig) => {
  const real = await orig<typeof import('../gather.js')>();
  return { ...real, gatherEvidence: vi.fn(real.gatherEvidence) };
});

import { getDb } from '../../db/connection.js';
import { runMigrations } from '../../db/migrations.js';
import { reportHandlers } from '../../agent/tools/cat/report.js';
import { gatherEvidence } from '../gather.js';
import { getReport } from '../store.js';

const AGENT = 'agent-under-test';
const call = (args: Record<string, unknown>) => reportHandlers.dojo_report({ agentId: AGENT, args } as never) as Promise<{ content: string; isError: boolean }>;
const draft = (report_id: string) => call({
  phase: 'draft', report_id, lane: 'other', title: 't', what_happened: 'w', what_should_have_happened: 's', why_it_went_wrong: 'y', fix_ideas: 'f',
});
const gather = async (): Promise<string> => {
  await call({ phase: 'gather', minutes: 10 });
  return (getDb().prepare('SELECT id FROM dojo_reports ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id;
};

beforeEach(() => {
  runMigrations();
  getDb().prepare('DELETE FROM dojo_reports').run();
  getDb().prepare("INSERT OR IGNORE INTO agents (id, name, status) VALUES (?, ?, 'idle')").run(AGENT, AGENT);
});
afterEach(() => { vi.useRealTimers(); });

describe('a draft written long after its gather', () => {
  it('reads the window as of the gather', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const gatheredAt = new Date();
    const id = await gather();
    vi.setSystemTime(gatheredAt.getTime() + 3_600_000);
    await draft(id);
    expect(vi.mocked(gatherEvidence).mock.lastCall?.[2]).toEqual(gatheredAt);
  });

  it('closes the report whose window is no longer held', async () => {
    const id = await gather();
    for (let i = 0; i < 32; i++) await gather();   // the oldest remembered window is dropped
    const answer = await draft(id);
    expect(answer.isError).toBe(true);
    expect(getReport(id)?.status).toBe('cancelled');
  });
});
