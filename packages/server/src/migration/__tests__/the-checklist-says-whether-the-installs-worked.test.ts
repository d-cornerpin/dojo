// A technique reads as set up only after a good installer run; a failed run is a card that needs the owner.
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type Database from 'better-sqlite3';
import type { ExportManifest } from '../manifest.js';

let db: Database.Database;
let child: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => (child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })),
}));
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { boxAfterAnImport, CONTENTS } from './a-box-after-an-import.js';
import { getChecks, runPostMigrationChecks, setLastManifest } from '../checks.js';
import { migrationRouter } from '../../gateway/routes/migration.js';

const ids = (): string[] => getChecks().map((c) => c.id);
async function installerEnds(code: number): Promise<void> {
  await migrationRouter.request('/run-dependency-setup', { method: 'POST' });
  child.emit('close', code);
  await vi.waitFor(async () => {
    const status = (await (await migrationRouter.request('/import/status')).json()) as { data: { installing: boolean } };
    expect(status.data.installing).toBe(false);
  });
}

describe('the checklist after an import', () => {
  it('follows what the installer did', async () => {
    db = boxAfterAnImport();
    const manifest = { contents: CONTENTS } as unknown as ExportManifest;
    setLastManifest(manifest);
    await runPostMigrationChecks(manifest);
    expect(ids()).not.toContain('technique-auto-sorter');
    expect(ids()).not.toContain('install-failed');

    await installerEnds(1);
    expect(ids()).not.toContain('technique-auto-sorter');
    expect(getChecks().find((c) => c.id === 'install-failed')).toMatchObject({ category: 'action', cta: { type: 'run_installer' } });

    await installerEnds(0);
    expect(ids()).toContain('technique-auto-sorter');
    expect(ids()).not.toContain('install-failed');
  });
});
