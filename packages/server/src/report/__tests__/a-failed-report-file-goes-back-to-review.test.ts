// An approved report that cannot be written to its file goes back to the card, where Post can be pressed again.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => h.db, closeDb: () => {}, getDbPath: () => '' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { createReport, attachDraft, submitForApproval, getReport, listOpenReports } from '../store.js';
import { bundleDir } from '../bundle.js';
import { reportsRouter } from '../../gateway/routes/reports.js';

beforeEach(() => {
  h.db = new Database(':memory:');
  runMigrations();
});

describe('POST /:id/approve on an unconnected box', () => {
  it('keeps the report waiting when the file cannot be written, and delivers it on the next press', async () => {
    const { id, lane, signature } = createReport('agent-1', 'tool-error', 'ds1-aaaaaaaaaaaa');
    attachDraft(id, { lane, signature, telemetry: {}, bundlePath: '', brief: {
      title: 'A title', whatHappened: 'It broke.', whatShouldHaveHappened: 'It should not.',
      whyItWentWrong: 'Unknown.', fixIdeas: 'None.',
    } });
    submitForApproval(id);
    const post = () => reportsRouter.request(`/${id}/approve`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seen: { updatedAt: getReport(id)!.updatedAt, account: null } }),
    });
    const blocked = path.join(bundleDir(id), 'report.md');
    fs.mkdirSync(blocked, { recursive: true });   // a folder where the file goes: the write fails

    expect((await post()).status).toBe(500);
    expect(listOpenReports().map((r) => r.id)).toEqual([id]);

    fs.rmdirSync(blocked);
    expect((await post()).status).toBe(200);
    expect(getReport(id)?.status).toBe('posted');
  });
});
