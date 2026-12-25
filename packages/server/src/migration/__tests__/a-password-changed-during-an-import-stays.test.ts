// The new Mac keeps its own password: the one that counts when the import swaps the files.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { homeDir } from '../../home.js';
import { loadSecrets, saveSecrets } from '../../config/loader.js';
import { makeExportFile } from './an-export-file.js';
import { stagedExport } from './a-staged-export.js';

vi.mock('../../db/connection.js', () => ({ closeDb: vi.fn(), getDb: vi.fn() }));
vi.mock('../../db/migrations.js', () => ({ runMigrations: vi.fn(), migrationAheadOfBuild: () => null }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../gateway/routes/system.js', () => ({ restartDojo: vi.fn() }));
vi.mock('../checks.js', () => ({ runPostMigrationChecks: vi.fn(async () => []), setLastManifest: vi.fn() }));
vi.mock('../../config/platform.js', () => ({ clearPlatformConfigCache: vi.fn() }));
const setPassword = (hash: string): void => saveSecrets({ ...loadSecrets(), dashboard_password_hash: hash });
// Stopping the agents is the first step after the long read of the upload: a change made meanwhile lands here.
vi.mock('../import-agents.js', () => ({ stopAgentRunsForImport: () => { setPassword('new-hash'); return []; }, resumeAgentsAfterFailedImport: vi.fn() }));

import { migrationRouter } from '../../gateway/routes/migration.js';

describe('an import', () => {
  it('keeps a password changed while it ran', async () => {
    fs.mkdirSync(`${homeDir()}/.dojo`, { recursive: true });
    setPassword('old-hash');
    const file = await makeExportFile(stagedExport(), 'password-for-test', homeDir());

    const res = await migrationRouter.request('/import', {
      method: 'POST', body: fs.readFileSync(file), headers: { 'x-export-password': 'password-for-test' },
    });

    expect(await res.json()).toMatchObject({ ok: true });
    expect(loadSecrets().dashboard_password_hash).toBe('new-hash');
  });
});
