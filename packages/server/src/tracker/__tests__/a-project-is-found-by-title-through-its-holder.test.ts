// A project the owner creates on the dashboard is his request, held by the main agent, so resolving its
// TITLE must find it through the holder column too (the task scope's rule), not only the requester.
// Driven through the resolver's own door (`resolveProjectId`) against the real migration chain.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-title-holder-test', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* no-op */ } }));

import { runMigrations } from '../../db/migrations.js';
import { resolveProjectId } from '../schema.js';
import { seedTrackerProject } from '../../work/__tests__/work-fixture.js';

const db = (): Database.Database => mockDb.current!;
const OWNER_ASKED = '11111111-1111-4111-8111-111111111111';
const ANOTHERS = '22222222-2222-4222-8222-222222222222';
const BOTH_WAYS = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

describe('a project is found by title through its holder', () => {
  it('the holder resolves a project the owner asked for it to hold', () => {
    seedTrackerProject(db(), { id: OWNER_ASKED, title: 'Spring cleaning', agentId: 'a1', createdBy: 'user' });
    const r = resolveProjectId('Spring cleaning', 'a1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.id).toBe(OWNER_ASKED);
  });

  it('a project neither held nor asked by the agent does not resolve', () => {
    seedTrackerProject(db(), { id: ANOTHERS, title: 'Quiet shelf', agentId: 'a2', createdBy: 'a2' });
    expect(resolveProjectId('Quiet shelf', 'a1').ok).toBe(false);
  });

  it('a project both held and asked by the same agent is still found', () => {
    seedTrackerProject(db(), { id: BOTH_WAYS, title: 'Old habit', agentId: 'a1', createdBy: 'a1' });
    expect(resolveProjectId('Old habit', 'a1').ok).toBe(true);
  });
});
