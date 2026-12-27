// What the old Mac was updating is not what this Mac is updating: its record does not come along.
import { it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../checks.js', () => ({ runPostMigrationChecks: vi.fn(async () => []), setLastManifest: vi.fn() }));
vi.mock('../import-recovery.js', () => ({ restartAfterFailedImport: vi.fn(), noteBackupStuck: vi.fn(), clearImportCard: vi.fn() }));
vi.mock('../../config/platform.js', () => ({ clearPlatformConfigCache: vi.fn() }));

import { performImport } from '../import.js';
import { homeDir } from '../../home.js';
import { makeExportFile } from './an-export-file.js';
import { stagedExport } from './a-staged-export.js';

it('an import brings the files and not the update record', async () => {
  const staged = stagedExport({ 'update-state.json': '{"step":"installing"}', 'prompts/a.md': 'a' });
  await performImport(await makeExportFile(staged, 'password-1'), 'password-1', async () => {}, async () => {});
  expect(fs.readFileSync(path.join(homeDir(), '.dojo', 'prompts', 'a.md'), 'utf8')).toBe('a');
  expect(fs.existsSync(path.join(homeDir(), '.dojo', 'update-state.json'))).toBe(false);
});
