// /import/status says the installer is running from its start until it has ended.
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()), spawn: () => child,
}));
vi.mock('../../migration/dependency-script.js', () => ({ buildCombinedInstaller: () => '' }));
vi.mock('../../migration/checks.js', () => ({
  getChecks: () => [], isMigrationDismissed: () => false, getLastManifest: () => null,
  dismissMigration: vi.fn(), runPostMigrationChecks: vi.fn(),
}));
vi.mock('../../migration/import.js', () => ({
  recordedOldCopy: () => null, deleteOldCopy: vi.fn(), performImport: vi.fn(), readManifestFromZip: vi.fn(), verifyArchive: vi.fn(),
}));
vi.mock('../ws.js', () => ({ broadcast: vi.fn() }));

const { migrationRouter } = await import('../routes/migration.js');

const installing = async (): Promise<unknown> =>
  ((await (await migrationRouter.request('/import/status')).json()) as { data: { installing: unknown } }).data.installing;

describe('the import status', () => {
  it('says true while the installer runs and false after it ends', async () => {
    expect(await installing()).toBe(false);
    await migrationRouter.request('/run-dependency-setup', { method: 'POST' });
    expect(await installing()).toBe(true);
    child.emit('close', 0);
    await vi.waitFor(async () => expect(await installing()).toBe(false));
  });
});
