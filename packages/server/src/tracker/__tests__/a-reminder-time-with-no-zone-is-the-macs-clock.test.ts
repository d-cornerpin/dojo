// A reminder's `when` with no zone is read on the Mac's clock: "5 PM" on a Los Angeles Mac fires at 5 PM there, the
// same moment with a Z fires at the same instant, a date alone is the start of that day there, and a named
// local_timezone is used and kept. Driven through executeTool on the real migration chain.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../pm-agent.js', async (orig) => ({ ...(await orig<object>()), ensurePMAgentRunning: () => {} }));

import { executeTool } from '../../agent/tools/index.js';
import { runMigrations } from '../../db/migrations.js';
import { freshReplyDb, testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';

const ORIGINAL_TZ = process.env.TZ;
beforeEach(() => { process.env.TZ = 'America/Los_Angeles'; freshReplyDb(runMigrations); });
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

async function remindAt(when: string, zone?: string): Promise<{ next_run_at: number; tz: string | null } | undefined> {
  const args = { kind: 'reminder', what: `Call the shop (${when})`, when, ...(zone ? { local_timezone: zone } : {}) };
  await executeTool(AGENT, { id: `call-${when}`, name: 'work_open', arguments: args });
  return testDb().prepare('SELECT next_run_at, tz FROM work WHERE title = ?').get(`Reminder: Call the shop (${when})`) as never;
}

describe('a reminder time with no zone is the Mac\'s clock', () => {
  it('"2027-01-15T17:00" fires at 5 PM Los Angeles time, the same instant as its Z form', async () => {
    const fivePm = Date.parse('2027-01-16T01:00:00Z');
    expect((await remindAt('2027-01-15T17:00'))?.next_run_at).toBe(fivePm);
    expect((await remindAt('2027-01-16T01:00:00Z'))?.next_run_at).toBe(fivePm);
  });

  it('a date alone is the start of that day on the Mac\'s clock, not midnight UTC', async () => {
    expect((await remindAt('2027-01-15'))?.next_run_at).toBe(Date.parse('2027-01-15T08:00:00Z'));
  });

  it('a named zone beside `when` is used and kept with the reminder', async () => {
    expect(await remindAt('2027-01-15T17:00', 'Asia/Tokyo')).toEqual({ next_run_at: Date.parse('2027-01-15T08:00:00Z'), tz: 'Asia/Tokyo' });
  });

  it('a date that does not exist opens no reminder', async () => {
    expect(await remindAt('2027-02-30T17:00')).toBeUndefined();
  });
});
