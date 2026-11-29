// A start-up check that installs or rebuilds imsg leaves the owner one standing notice: macOS may need his leave again for
// the new program to control Messages. A run that finds imsg already in place says nothing new. The script run is a stand-in.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { promisify } from 'node:util';

const out = vi.hoisted(() => ({ stdout: '' }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: async () => ({ stdout: out.stdout, stderr: '' }) });
  return { ...real, default: { ...real, execFile }, execFile };
});

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { ensureSystemDeps } from '../ensure-system-deps.js';

const notice = () => getDb().prepare("SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'").get() as { value: string } | undefined;
const dismiss = () => getDb().prepare("INSERT INTO healer_state (scope, key, at_ms) VALUES ('owner_dismissed', 'dep:imsg-permission', 0)").run();
const dismissed = () => !!getDb().prepare("SELECT 1 FROM healer_state WHERE scope = 'owner_dismissed' AND key = 'dep:imsg-permission'").get();

beforeAll(() => { runMigrations(); });

describe('a newly built imsg', () => {
  it('stands as one notice naming where the permission is given; an imsg already in place adds none', async () => {
    out.stdout = 'PRESENT:imsg\n';
    await ensureSystemDeps();
    expect(notice()).toBeUndefined();
    out.stdout = 'INSTALLED:imsg\n';
    await ensureSystemDeps();
    expect(notice()?.value).toContain('Automation');
  });

  it('a later rebuild tells him again even after he dismissed the first notice', async () => {
    dismiss();
    out.stdout = 'INSTALLED:imsg\n';
    await ensureSystemDeps();
    expect(notice()).toBeDefined();
    expect(dismissed()).toBe(false);
  });
});
