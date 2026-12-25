// A reminder time the calendar does not have (Feb 30, month 13, hour 25, minute 60) is refused with the plain
// reason, never slid into a day nobody asked for. Its neighbours open: Feb 28, a real leap day, fractional seconds,
// and 02:30 on US spring-forward day, which resolves forward within the same day. Driven through executeTool.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../pm-agent.js', async (orig) => ({ ...(await orig<object>()), ensurePMAgentRunning: () => {} }));

import { executeTool, toolResultOf } from '../../agent/tools/index.js';
import { runMigrations } from '../../db/migrations.js';
import { freshReplyDb, testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';

const ORIGINAL_TZ = process.env.TZ;
beforeEach(() => { process.env.TZ = 'America/Los_Angeles'; freshReplyDb(runMigrations); });
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

async function remindAt(when: string): Promise<{ content: string; nextRun: number | null }> {
  const out = toolResultOf(await executeTool(AGENT, { id: `call-${when}`, name: 'work_open', arguments: { kind: 'reminder', what: `Stand up (${when})`, when } }));
  const row = testDb().prepare('SELECT next_run_at FROM work WHERE title = ?').get(`Reminder: Stand up (${when})`) as { next_run_at: number } | undefined;
  return { content: out.content, nextRun: row?.next_run_at ?? null };
}

describe('a time that does not exist is refused', () => {
  it.each([
    ['Feb 30', '2027-02-30T09:00'],
    ['month 13', '2027-13-01T09:00'],
    ['hour 25', '2027-07-16T25:00'],
    ['minute 60', '2027-07-16T09:60'],
    ['Feb 30 with Z', '2027-02-30T09:00:00Z'],
    ['Feb 29 of a common year with an offset', '2027-02-29T09:00:00+02:00'],
  ])('refuses %s, naming the time, and opens nothing', async (_name, when) => {
    const r = await remindAt(when);
    expect(r.nextRun).toBeNull();
    expect(r.content).toContain(when);
  });

  it.each([
    ['Feb 28', '2027-02-28T09:00', '2027-02-28T17:00:00Z'],
    ['a real leap day', '2028-02-29T09:00', '2028-02-29T17:00:00Z'],
    ['a real leap day with an offset', '2028-02-29T09:00:00+02:00', '2028-02-29T07:00:00Z'],
    ['fractional seconds', '2027-02-28T09:00:00.000', '2027-02-28T17:00:00Z'],
    ['the spring-forward gap', '2027-03-14T02:30', '2027-03-14T10:30:00Z'],
  ])('opens %s at the moment it means', async (_name, when, instant) => {
    expect((await remindAt(when)).nextRun).toBe(Date.parse(instant));
  });
});
