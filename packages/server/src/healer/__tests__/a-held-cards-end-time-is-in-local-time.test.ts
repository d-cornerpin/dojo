// The time a hold ends is shown in the Mac's own time, through the Dojo's one formatter, never as UTC text.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: () => undefined }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { seedTrackerTask } from '../../work/__tests__/work-fixture.js';
import { renderClockTime, renderInstant } from '../../memory/message-stamp.js';
import { holdWords } from '../../work/tracker-view.js';
import { wordsOf, stallKey } from '../owner-notices.js';

const UNTIL = Date.parse('2026-12-01T17:30:00Z');

describe("a held card's end time is in local time", () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    seedTrackerTask(mockDb.current, { id: 't1', title: 'Write the guide', agentId: 'a1', status: 'in_progress' });
    mockDb.current.prepare("UPDATE work SET hold_kind = 'paused', hold_reason = 'the venue confirms', paused_until = ? WHERE id = 't1'").run(UNTIL);
  });
  afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

  it('the stall card says until the time a person reads, with no offset', () => {
    const words = wordsOf(stallKey('t1'));
    expect(words).toContain(`waiting on: the venue confirms, until ${renderClockTime(UNTIL)}`);
    expect(words).not.toContain('UTC');
  });

  it('holdWords with no time function still words the end for the agent, with its offset', () => {
    expect(holdWords({ hold: 'waiting on: the venue confirms', until: UNTIL })).toContain(`until ${renderInstant(UNTIL)}`);
  });
});
