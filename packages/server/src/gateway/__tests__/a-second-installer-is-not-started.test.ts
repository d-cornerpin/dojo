// While the installer runs, a second start follows it instead of running beside it.
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
const spawn = vi.fn(() => child);
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()), spawn,
}));
vi.mock('../../migration/dependency-script.js', () => ({ buildCombinedInstaller: () => '' }));
vi.mock('../../migration/checks.js', () => ({ getLastManifest: () => null }));
vi.mock('../../migration/import.js', () => ({}));
vi.mock('../ws.js', () => ({ broadcast: vi.fn() }));

const { migrationRouter } = await import('../routes/migration.js');

describe('the dependency installer', () => {
  it('runs once when it is asked for twice', async () => {
    const first = await migrationRouter.request('/run-dependency-setup', { method: 'POST' });
    const second = await migrationRouter.request('/run-dependency-setup', { method: 'POST' });
    expect(await second.json()).toEqual(await first.json());
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
