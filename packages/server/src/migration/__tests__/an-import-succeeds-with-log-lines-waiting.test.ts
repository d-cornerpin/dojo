// A log flush in the middle of the swap must not make the home folder again and fail the import.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
import { createLogger } from '../../logger.js';
import { makeExportFile } from './an-export-file.js';
import { stagedExport } from './a-staged-export.js';

vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../checks.js', () => ({ runPostMigrationChecks: vi.fn(async () => []), setLastManifest: vi.fn() }));
vi.mock('../../config/platform.js', () => ({ clearPlatformConfigCache: vi.fn() }));

import { performImport } from '../import.js';

describe('an import', () => {
  it('succeeds with 49 log lines waiting to be written', async () => {
    fs.mkdirSync(path.join(homeDir(), '.dojo'), { recursive: true });
    const file = await makeExportFile(stagedExport({ 'notes/imported.txt': 'imported' }), 'password-for-test', homeDir());
    const logger = createLogger('test');
    // Starts from an empty buffer: the logger writes waiting lines out after half a second.
    const fill = async () => {
      await new Promise((r) => setTimeout(r, 600));
      for (let i = 0; i < 49; i++) logger.info(`waiting line ${i}`);
    };

    await performImport(file, 'password-for-test', fill, async () => {});

    expect(fs.readFileSync(path.join(homeDir(), '.dojo', 'notes', 'imported.txt'), 'utf-8')).toBe('imported');
  });
});
