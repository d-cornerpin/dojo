// A symbolic link arrives as a link and a script keeps its executable mark.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../checks.js', () => ({ runPostMigrationChecks: vi.fn(async () => []), setLastManifest: vi.fn() }));
vi.mock('../import-recovery.js', () => ({ restartAfterFailedImport: vi.fn(), noteBackupStuck: vi.fn(), clearImportCard: vi.fn() }));
vi.mock('../../config/platform.js', () => ({ clearPlatformConfigCache: vi.fn() }));

import { performImport } from '../import.js';
import { homeDir } from '../../home.js';
import { makeExportFile } from './an-export-file.js';

describe('an import', () => {
  it('restores links as links and scripts as executable', async () => {
    const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-'));
    const tech = path.join(staged, 'techniques', 't');
    fs.mkdirSync(path.join(tech, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tech, 'lib', 'a.txt'), 'a');
    fs.writeFileSync(path.join(tech, 'run.sh'), '#!/bin/sh\n');
    fs.chmodSync(path.join(tech, 'run.sh'), 0o755);
    fs.symlinkSync('lib', path.join(tech, 'libdir'));
    fs.symlinkSync('lib/a.txt', path.join(tech, 'a-link'));

    await performImport(await makeExportFile(staged, 'password-1'), 'password-1', async () => {}, async () => {});

    const restored = path.join(homeDir(), '.dojo', 'techniques', 't');
    expect(fs.readlinkSync(path.join(restored, 'libdir'))).toBe('lib');
    expect(fs.readlinkSync(path.join(restored, 'a-link'))).toBe('lib/a.txt');
    expect(fs.statSync(path.join(restored, 'run.sh')).mode & 0o777).toBe(0o755);
  });
});
