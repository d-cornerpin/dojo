// A call is judged by the permissions the agent holds now, and judging stores no copy of them.
// Driven through executeTool.

import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'grant-now-'));
vi.stubEnv('DOJO_HOME', home);
vi.stubEnv('HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const { executeTool, toolWasBlocked } = await import('../index.js');

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a permission change', () => {
  it('is what the next call is judged by, and no copy is stored', async () => {
    migrations.runMigrations();
    const db = connection.getDb();
    db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES ('helper', 'Helper', 'idle', '{}', 'sensei', ?)")
      .run(JSON.stringify({ file_read: ['~/trip/**'] }));
    fs.mkdirSync(path.join(home, 'trip'));
    fs.writeFileSync(path.join(home, 'trip', 'packing.txt'), 'tent');
    const read = async (id: string) => toolWasBlocked(await executeTool('helper', {
      id, name: 'file_read', arguments: { path: path.join(home, 'trip', 'packing.txt') },
    }));

    expect(await read('c1')).toBe(false);
    db.prepare("UPDATE agents SET permissions = ? WHERE id = 'helper'").run(JSON.stringify({ file_read: [] }));
    expect(await read('c2')).toBe(true);
    expect(db.prepare('SELECT COUNT(*) FROM grant_rule').pluck().get()).toBe(0);
  });
});
