// A move file with no database in it would leave an empty Dojo: it is refused before anything stops.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { makeExportFile } from './an-export-file.js';

vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { performImport } from '../import.js';

describe('an import', () => {
  it('refuses a file without a database and touches nothing', async () => {
    const live = path.join(homeDir(), '.dojo', 'mine.txt');
    fs.mkdirSync(path.dirname(live), { recursive: true });
    fs.writeFileSync(live, 'mine');
    const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-'));
    fs.writeFileSync(path.join(staged, 'note.txt'), 'only a note');
    const file = await makeExportFile(staged, 'password-for-test', homeDir());
    const stop = vi.fn(async () => {});

    await expect(performImport(file, 'password-for-test', stop, async () => {})).rejects.toThrow(/no database/);

    expect(stop).not.toHaveBeenCalled();
    expect(fs.readFileSync(live, 'utf-8')).toBe('mine');
  });
});
