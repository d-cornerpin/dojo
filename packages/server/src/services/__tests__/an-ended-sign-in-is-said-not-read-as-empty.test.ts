// An account whose sign-in ended is named as one that could not be read, in the agenda, the stored calendar
// picture and the agent's instructions, while another account of the same provider works.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => mockDb.current!,
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-ended-sign-in-test', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { insertGoogleAccount } from '../../google/accounts.js';
import { unifiedCalendarAgenda } from '../../tools/unified-read.js';
import { refreshOwnerSnapshot } from '../owner-now.js';
import { renderIntegrationReconnect } from '../../prompt/assembler.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const enabledServices = JSON.stringify({ calendar: true });
  insertGoogleAccount({ id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, accessToken: 'token', tokenExpiresAt: Date.now() + 3_600_000, enabledServices });
  insertGoogleAccount({ id: 'user', kind: 'user', email: 'owner@example.com', connected: false, enabledServices });
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
});

describe('an ended sign-in', () => {
  it('is named in the agenda, marks the stored picture as incomplete, and is told in the instructions', async () => {
    const out = await unifiedCalendarAgenda({}, 'a1', 'Agent');
    expect(out).toContain('could not read owner Google calendar (owner@example.com): Not authenticated');
    expect(out).not.toContain('No events on any connected calendar');

    await refreshOwnerSnapshot();
    const row = mockDb.current!.prepare(`SELECT value FROM config WHERE key = 'owner_calendar'`).get() as { value: string };
    expect(JSON.parse(row.value)).toMatchObject({ failed: true });

    expect(renderIntegrationReconnect('a1').join('\n')).toContain("the owner's account owner@example.com has expired");
  });
});
