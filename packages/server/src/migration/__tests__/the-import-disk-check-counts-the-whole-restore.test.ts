// The scan's green disk mark means the restore fits: the upload three times over and the database twice.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { makeExportFile } from './an-export-file.js';
import { stagedExport } from './a-staged-export.js';

const disk = vi.hoisted(() => ({ free: 0 }));
vi.mock('../../update/disk-preflight.js', async (orig) => ({ ...(await orig<object>()), freeBytesAt: () => disk.free }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { migrationRouter } from '../../gateway/routes/migration.js';

describe('the import scan', () => {
  it('passes the disk only when the whole restore fits', async () => {
    const file = fs.readFileSync(await makeExportFile(stagedExport(), 'password-for-test'));
    // The test export names a database of no size, so the file is the whole need.
    const scan = async (free: number) => {
      disk.free = free;
      const res = await migrationRouter.request('/preflight', { method: 'POST', body: file, headers: { 'x-export-password': 'password-for-test' } });
      return (await res.json() as { data: { diskOk: boolean; needBytes: number } }).data;
    };

    expect((await scan(2 * file.length)).diskOk).toBe(false);
    expect(await scan(3 * file.length)).toMatchObject({ diskOk: true, needBytes: 3 * file.length });
  });
});
