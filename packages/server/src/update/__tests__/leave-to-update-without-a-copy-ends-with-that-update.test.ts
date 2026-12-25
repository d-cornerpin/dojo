// The file that lets one update go on without a data copy is gone once an update is confirmed healthy, also when
// that update made its copy after all and never needed the file.
import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const connection = await import('../../db/connection.js');
(await import('../../db/migrations.js')).runMigrations();
const { MIGRATION_BACKUP_OVERRIDE_FILE } = await import('../../db/migration-backup.js');
const { scheduleUpdateHealthConfirm } = await import('../../update-episode.js');
const { markBootingNew, readMarker } = await import('../../update-state.js');

afterAll(() => { vi.useRealTimers(); connection.closeDb(); });

describe('leave to update without a data copy', () => {
  it('ends when the update is confirmed healthy', () => {
    const file = path.join(process.env.DOJO_HOME as string, '.dojo', 'data', MIGRATION_BACKUP_OVERRIDE_FILE);
    fs.writeFileSync(file, '');
    vi.useFakeTimers();
    markBootingNew();
    scheduleUpdateHealthConfirm();
    expect(fs.existsSync(file), 'a start that fails before that can still use it').toBe(true);
    vi.advanceTimersByTime(90_000);
    expect(readMarker()?.phase).toBe('healthy');
    expect(fs.existsSync(file)).toBe(false);
  });
});
