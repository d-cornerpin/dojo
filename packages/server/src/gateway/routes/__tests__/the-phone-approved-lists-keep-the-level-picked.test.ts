// The phone approved lists (SMS senders, voice callers) are saved through the settings door: the level picked
// is kept, any other word or none reads as Don't Over-Share, and a number left out is off the list.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../../db/migrations.js';
import { configRouter } from '../config.js';
import { getTwilioSmsSafeSenders, getTwilioVoiceSafeCallers } from '../../../services/channel-safe-senders.js';

const LISTS = [
  ['twilio_sms_approved_senders', getTwilioSmsSafeSenders],
  ['twilio_voice_approved_callers', getTwilioVoiceSafeCallers],
] as const;

const PATRON = { name: 'Patron', address: '+12025550100' };

const save = async (key: string, list: object[]): Promise<number> => {
  const row = mockDb.current!.prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined;
  const res = await configRouter.request(`/settings/${key}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: JSON.stringify(list), base: row?.value ?? null }),
  });
  return res.status;
};

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe.each(LISTS)('the phone approved list %s', (key, read) => {
  it('keeps the level picked', async () => {
    expect(await save(key, [{ ...PATRON, sharing_level: 'project_only' }])).toBe(200);
    expect(read()[0]).toMatchObject({ address: PATRON.address, sharing_level: 'project_only' });
  });

  it.each([['an unknown', 'everything'], ['a missing', undefined]])("reads %s level as Don't Over-Share", async (_what, level) => {
    expect(await save(key, [{ ...PATRON, sharing_level: level }])).toBe(200);
    expect(read()[0].sharing_level).toBe('dont_overshare');
  });

  it('drops a number left out of the saved list', async () => {
    await save(key, [PATRON]);
    expect(await save(key, [])).toBe(200);
    expect(read()).toEqual([]);
  });
});
