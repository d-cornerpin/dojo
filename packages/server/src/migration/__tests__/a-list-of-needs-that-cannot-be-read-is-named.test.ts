// A technique whose dependencies.json cannot be read is named by the checklist and by the installer, never read as
// needing nothing.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { boxAfterAnImport, CONTENTS } from './a-box-after-an-import.js';

const db = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => db.current ?? { prepare: () => ({ all: () => techniques }) } }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runInstaller, techniques } from './an-installer-run.js';
import { runPostMigrationChecks } from '../checks.js';

const BROKEN = [['cut off', '{"system_packages": ['], ['a word where a list goes', '{"system_packages":"jq"}']];

describe.each(BROKEN)('a list of needs that is %s', (_what, text) => {
  const spoil = (): void => fs.writeFileSync(path.join(techniques[0].directory_path, 'dependencies.json'), text);

  it('is named by the installer', () => {
    db.current = null;
    const run = runInstaller([{ name: 'Odd', manifest: {} }], '', spoil);
    expect(run.output).toContain('the installs of the technique Odd');
    expect(run.status).toBe(1);
  });

  it('is named by the checklist', async () => {
    const box = boxAfterAnImport() as Database.Database;
    db.current = box;
    const { directory_path: dir } = box.prepare('SELECT directory_path FROM techniques').get() as { directory_path: string };
    fs.writeFileSync(path.join(dir, 'dependencies.json'), text);
    const checks = await runPostMigrationChecks({ contents: CONTENTS as never });
    expect(checks.find((c) => c.id === 'technique-deps-sorter')?.detailItems?.[0].text).toMatch(/could not be read/);
  });
});
