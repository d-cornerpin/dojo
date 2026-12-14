// `busyWith()` is the one answer to "is anything running now": the names of the agents with a live run, sorted,
// each once, plus the words `a reply being sent` when a send is in flight. A `working` row with no live run is stale.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const MAIN = 'agent-main';
const HELPER = 'agent-helper';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'busy-with-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { activeRuns } = await import('../shared-state.js');
const { repliesMidSend } = await import('../shared-state.js');
const { busyWith } = await import('../agent-status.js');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Main', 'idle'), (?, 'Helper', 'idle')").run(MAIN, HELPER);
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(() => {
  activeRuns.clear();
  repliesMidSend.clear();
  connection.getDb().prepare("UPDATE agents SET status = 'idle'").run();
});

describe('busyWith names what is running', () => {
  it('is empty when nothing is running', () => {
    expect(busyWith()).toEqual([]);
  });

  it('names the agent whose id is in activeRuns', () => {
    activeRuns.add(MAIN);
    expect(busyWith()).toEqual(['Main']);
  });

  it('names a live run once whatever its row says, and not a working row without a live run', () => {
    connection.getDb().prepare("UPDATE agents SET status = 'working' WHERE id = ?").run(HELPER);
    activeRuns.add(MAIN);
    expect(busyWith()).toEqual(['Main']);
    connection.getDb().prepare("UPDATE agents SET status = 'working' WHERE id = ?").run(MAIN);
    expect(busyWith()).toEqual(['Main']);
  });

  it('ends the list with the words a reply being sent when a send is in flight', () => {
    repliesMidSend.add('row-1');
    const busy = busyWith();
    expect(busy).toEqual(['a reply being sent']);
  });
});
