// A report left approved by a restart was not posted as far as the box knows: at start it waits on its card again.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => h.db, closeDb: () => {}, getDbPath: () => '' }));

import { runMigrations } from '../../db/migrations.js';
import { createReport, attachDraft, submitForApproval, approveOnce, getReport, listOpenReports, releaseStrandedApprovals } from '../store.js';

describe('a restart while a report is being posted', () => {
  it('puts the report back to wait for a decision', () => {
    h.db = new Database(':memory:');
    runMigrations();
    const { id, lane, signature } = createReport('agent-1', 'tool-error', 'ds1-aaaaaaaaaaaa');
    attachDraft(id, { lane, signature, telemetry: {}, bundlePath: '', brief: {
      title: 'A title', whatHappened: 'It broke.', whatShouldHaveHappened: 'It should not.',
      whyItWentWrong: 'Unknown.', fixIdeas: 'None.',
    } });
    submitForApproval(id);
    approveOnce(id, getReport(id)!.updatedAt);
    expect(listOpenReports()).toEqual([]);

    releaseStrandedApprovals();

    expect(listOpenReports().map((r) => r.id)).toEqual([id]);
  });
});
