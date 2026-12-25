// A file tool says why it could not look at a path; only a path that is not there is "not found".

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { home, text } = await scratchDojo('unreadable-folder', { 'work/locked/report.md': 'x' });
const folder = path.join(home, 'work', 'locked');
const { getDb } = await import('../../../db/connection.js');

describe('a file that cannot be looked at is not called missing', () => {
  it.each([
    ['file_read', { path: path.join(folder, 'report.md') }],
    ['file_list', { path: path.join(folder, 'older') }],
    ['file_patch', { path: path.join(folder, 'report.md'), patches: [{ search: 'x', replace: 'y' }] }],
  ] as const)('%s answers with the refusal of the disk and leaves it in the audit', async (tool, args) => {
    getDb().prepare('DELETE FROM audit_log').run();
    fs.chmodSync(folder, 0o000);
    try {
      const answer = await text(MAIN, tool, args);
      expect(answer).toContain('EACCES');
      expect(answer).not.toContain('not found');
      const row = getDb().prepare('SELECT result, detail FROM audit_log WHERE target = ?').get(args.path);
      expect(row).toMatchObject({ result: 'error', detail: expect.stringContaining('EACCES') });
    } finally {
      fs.chmodSync(folder, 0o700);
    }
  });
});
