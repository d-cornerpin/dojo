// Teams exists only for work or school accounts, so the services route refuses to switch it on for a personal one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => mockDb.current,
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

const { runMigrations } = await import('../../../db/migrations.js');
const { insertMicrosoftAccount, getMicrosoftAccount } = await import('../../../microsoft/accounts.js');
const { microsoftRouter } = await import('../microsoft.js');

const put = (query: string, body: unknown) => microsoftRouter.request(`/services${query}`, { method: 'PUT', body: JSON.stringify(body) });
const stored = () => getMicrosoftAccount('agent')?.enabledServices ?? null;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('PUT /services with teams on', () => {
  it.each(['?accountId=agent', '?slot=agent'])('a personal account is refused and unchanged (%s)', async (query) => {
    insertMicrosoftAccount({ id: 'agent', kind: 'agent', position: 1, email: 'person@example.com', accountType: 'msa', connected: true });
    const before = stored();
    const res = await put(query, { teams: true });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('work or school');
    expect(stored()).toBe(before);
  });

  it('a work account is given Teams', async () => {
    insertMicrosoftAccount({ id: 'agent', kind: 'agent', position: 1, email: 'person@example.com', accountType: 'entra', connected: true });
    expect((await put('?accountId=agent', { teams: true })).status).toBe(200);
    expect(JSON.parse(stored() ?? '{}')).toMatchObject({ teams: true });
  });
});
