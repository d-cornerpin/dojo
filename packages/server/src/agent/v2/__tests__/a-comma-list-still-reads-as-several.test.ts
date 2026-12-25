// A tool that has always read "one, two" as two still does: a text with commas is not made into one long value.
// Driven through executeTool for contacts; the tracker's weekday list is left as text for the tool to read.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));

import { executeTool } from '../../tools/index.js';
import { repairArgTypes } from '../../tools/validate-args.js';
import { toolDefinitionsByName } from '../../tools/definitions.js';
import { runMigrations } from '../../../db/migrations.js';
import { testDb, AGENT, freshReplyDb } from './helpers/reply-sender.js';

beforeEach(() => { freshReplyDb(runMigrations); });

describe('a comma list sent as text', () => {
  it('files two addresses on a contact, and keeps weekdays for the tracker to read', async () => {
    const res = await executeTool(AGENT, { id: 'c1', name: 'contact_remember', arguments: { display_name: 'Pat Example', emails: 'pat@example.com, pat@example.org' } });
    expect(res.isError).toBeFalsy();
    const row = testDb().prepare('SELECT emails FROM contacts').get() as { emails: string };
    expect(JSON.parse(row.emails)).toEqual(['pat@example.com', 'pat@example.org']);
    expect(repairArgTypes(toolDefinitionsByName().get('work_open'), { repeat_days_of_week: 'mon,wed' }))
      .toEqual({ repeat_days_of_week: 'mon,wed' });
  });
});
