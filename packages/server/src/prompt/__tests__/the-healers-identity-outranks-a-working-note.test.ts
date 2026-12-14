// The Healer's identity is its soul file, and a charter on an agent's own row is read as written. A system message
// is never an identity.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import realOs from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const HOME_DIR_NAME = 'dojo-t57-healer-identity';

// The platform resolves `~/.dojo` in exactly one place — `src/home.ts` — so that is
// what a test redirects. Computed inside the factory, which runs before this module's
// own bindings initialise.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-t57-healer-identity');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { readStoredCharter, getSoulContent } from '../assembler.js';
import { WORKING_NOTE_PREFIX } from '@dojo/shared';
import { soulFileForAgent } from '../assembler.js';
import * as platform from '../../config/platform.js';

const HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), HOME_DIR_NAME);
const PROMPTS = path.join(HOME, '.dojo', 'prompts');

const PRIMARY = 'courier';
const HEALER = 'healer';

// The measured row, to the byte class that was found: an 88-byte demoted narration.
const THE_88_BYTE_NOTE =
  `${WORKING_NOTE_PREFIX}Two issues to address: the scheduler backlog and the stale model row.`;

const HEALER_SOUL_ROW =
  '# Identity\n\nYou are the Healer, the dojo\'s self-healing agent. You have two jobs:\n\n'
  + '1. **Daily diagnostics** …\n2. **Injury recovery** …';

function seedAgent(id: string, name: string, charter: string | null = null): void {
  mockDb.current!
    .prepare("INSERT INTO agents (id, name, status, charter) VALUES (?, ?, 'idle', ?)")
    .run(id, name, charter);
}

function setConfig(key: string, value: string): void {
  mockDb.current!
    .prepare(
      `INSERT INTO config (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value);
}

beforeEach(async () => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(PROMPTS, { recursive: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  mockDb.current = new Database(':memory:');
  runMigrations();
  setConfig('primary_agent_id', PRIMARY);
  setConfig('primary_agent_name', 'Courier');
  setConfig('healer_agent_id', HEALER);
  setConfig('healer_agent_name', 'Healer');
  setConfig('owner_name', 'Householder');
  platform.clearPlatformConfigCache();
  seedAgent(PRIMARY, 'Courier');
  seedAgent(HEALER, 'Healer');            // charter NULL — the measured shape
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('the Healers identity outranks a working note', () => {
  it('T59 CONTROL: the Healer itself no longer takes this path at all — its soul is a FILE now', async () => {
    insertMessage({ id: 'n1', agentId: HEALER, role: 'system', content: THE_88_BYTE_NOTE });

    // The rule below still answers for the Healer's ROWS…
    expect(readStoredCharter(HEALER)).toBe('');
    // …but nothing asks it any more: the file outranks the whole charter path.
    expect(soulFileForAgent(HEALER)?.file).toBe('HEALER-SOUL.md');
    expect(getSoulContent(HEALER)).toContain('# Diagnostic Runbook');
  });

  it('CONTROL: agents.charter still outranks every row', () => {
    mockDb.current!.prepare('UPDATE agents SET charter = ? WHERE id = ?')
      .run('# Identity\n\nDeclared charter, column-backed.', HEALER);
    insertMessage({ id: 'n1', agentId: HEALER, role: 'system', content: THE_88_BYTE_NOTE });
    insertMessage({ id: 's1', agentId: HEALER, role: 'system', content: HEALER_SOUL_ROW });

    expect(readStoredCharter(HEALER)).toBe('# Identity\n\nDeclared charter, column-backed.');
  });
});
