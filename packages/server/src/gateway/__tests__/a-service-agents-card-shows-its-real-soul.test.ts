// The agent card's prompt surface and the runtime's assembled soul share one source.
// An engine marker row is never presented as an agent's identity, on either surface.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import realOs from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

// A per-run root from vitest.config.ts plus worker id and pid keep concurrent lanes apart.
// The tmpdir fallback keeps the pid suffix, so a foreign config cannot collide either.
const TEST_HOME_ROOT = process.env.DOJO_TEST_HOME_ROOT && process.env.DOJO_TEST_HOME_ROOT !== ''
  ? process.env.DOJO_TEST_HOME_ROOT
  : realOs.tmpdir();
const HOME_DIR_NAME = `t40-soul-surface-w${process.env.VITEST_POOL_ID ?? 'x'}-${process.pid}`;

// Hoisted above this module's bindings, so the dir name is computed inside.
vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const root = process.env.DOJO_TEST_HOME_ROOT && process.env.DOJO_TEST_HOME_ROOT !== ''
    ? process.env.DOJO_TEST_HOME_ROOT
    : o.tmpdir();
  const dir = p.join(root, `t40-soul-surface-w${process.env.VITEST_POOL_ID ?? 'x'}-${process.pid}`);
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
vi.mock('../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { getSoulContent } from '../../prompt/assembler.js';
import { readAgentPromptSurface, writeAgentPromptSurface } from '../../prompt/agent-prompt-surface.js';
import { NO_REPLY_CLOSED_MARKER } from '@dojo/shared';
import { FX, FXID } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

const HOME = path.join(TEST_HOME_ROOT, HOME_DIR_NAME);
const PROMPTS = path.join(HOME, '.dojo', 'prompts');

const PRIMARY = FXID.n4;
const PM = FXID.n5;
const TRAINER = 'trainer';
const SUB = 'sub-agent-1';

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
  // The hoisted factory computes the name too; refuse any drift between the two.
  const { homeDir } = await import('../../home.js');
  if (homeDir() !== HOME) {
    throw new Error(`fixture drift: the home.js mock resolves ${homeDir()}, this test writes ${HOME}`);
  }
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(PROMPTS, { recursive: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  mockDb.current = new Database(':memory:');
  runMigrations();
  setConfig('primary_agent_id', PRIMARY);
  setConfig('primary_agent_name', FX.n4);
  setConfig('pm_agent_id', PM);
  setConfig('pm_agent_name', FX.n5);
  setConfig('trainer_agent_id', TRAINER);
  setConfig('trainer_agent_name', 'Trainer');
  setConfig('owner_name', FX.n11);
  // platform.ts caches config; re-read it against this database.
  const platform = await import('../../config/platform.js');
  platform.clearPlatformConfigCache();
  seedAgent(PRIMARY, FX.n4);
  seedAgent(PM, FX.n5);
  seedAgent(TRAINER, 'Trainer');
  seedAgent(SUB, 'Scout', 'You are Scout. Find things and report back.');
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('the PM card reads the soul the runtime reads', () => {
  it('THE OWNERS BOX: the oldest surviving system row is an engine marker — and it is NOT what the card shows', () => {
    insertMessage({ id: 'm1', agentId: PM, role: 'system', content: NO_REPLY_CLOSED_MARKER });
    insertMessage({ id: 'm2', agentId: PM, role: 'system', content: `# Identity\n\nYou are ${FX.n5}…` });

    const shown = readAgentPromptSurface(PM);

    expect(shown).not.toBe(NO_REPLY_CLOSED_MARKER);
    expect(shown).not.toContain('ended turn without replying');
    // One source: the card shows what the runtime assembles as `sys.identity`.
    expect(shown).toBe(getSoulContent(PM));
  });

  it('an edit through the card reaches the runtime (today it writes a row the model never sees)', () => {
    insertMessage({ id: 'm1', agentId: PM, role: 'system', content: NO_REPLY_CLOSED_MARKER });

    writeAgentPromptSurface(PM, `# Identity\n\nYou are ${FX.n5} and you validate closes.`);

    expect(getSoulContent(PM)).toBe(`# Identity\n\nYou are ${FX.n5} and you validate closes.`);
    expect(readAgentPromptSurface(PM)).toBe(`# Identity\n\nYou are ${FX.n5} and you validate closes.`);
  });

  it('the trainer rides the same surface', () => {
    insertMessage({ id: 't1', agentId: TRAINER, role: 'system', content: NO_REPLY_CLOSED_MARKER });
    expect(readAgentPromptSurface(TRAINER)).toBe(getSoulContent(TRAINER));
    writeAgentPromptSurface(TRAINER, '# Trainer\n\nYou make techniques.');
    expect(getSoulContent(TRAINER)).toBe('# Trainer\n\nYou make techniques.');
  });
});

describe('controls — nothing else moves', () => {
  it('the primary still reads and writes SOUL.md', () => {
    fs.writeFileSync(path.join(PROMPTS, 'SOUL.md'), `# ${FX.n4}\n\nBe useful.`, 'utf-8');
    expect(readAgentPromptSurface(PRIMARY)).toBe(`# ${FX.n4}\n\nBe useful.`);
    writeAgentPromptSurface(PRIMARY, `# ${FX.n4}\n\nBe brief.`);
    expect(fs.readFileSync(path.join(PROMPTS, 'SOUL.md'), 'utf-8')).toBe(`# ${FX.n4}\n\nBe brief.`);
  });

  it('an ordinary sub-agent shows its stored charter, and an edit round-trips to the runtime', () => {
    expect(readAgentPromptSurface(SUB)).toBe('You are Scout. Find things and report back.');
    writeAgentPromptSurface(SUB, 'You are Scout. Report only when asked.');
    expect(readAgentPromptSurface(SUB)).toBe('You are Scout. Report only when asked.');
    expect(getSoulContent(SUB)).toContain('You are Scout. Report only when asked.');
  });

  it('a legacy sub-agent with NO charter never shows an engine marker as its identity', () => {
    seedAgent('legacy-1', 'Legacy', null);
    insertMessage({ id: 'L1', agentId: 'legacy-1', role: 'system', content: NO_REPLY_CLOSED_MARKER });
    insertMessage({ id: 'L2', agentId: 'legacy-1', role: 'system', content: '[Mission] Watch the inbox.' });

    expect(readAgentPromptSurface('legacy-1')).toBe('[Mission] Watch the inbox.');
    // The runtime rejects the marker too: one rule serves both surfaces.
    expect(getSoulContent('legacy-1')).toContain('[Mission] Watch the inbox.');
    expect(getSoulContent('legacy-1')).not.toContain('ended turn without replying');
  });

  it('a legacy sub-agent with ONLY markers falls through to the synthesized identity', () => {
    seedAgent('legacy-2', 'Ghost', null);
    insertMessage({ id: 'G1', agentId: 'legacy-2', role: 'system', content: NO_REPLY_CLOSED_MARKER });
    expect(readAgentPromptSurface('legacy-2')).toBe('');
    expect(getSoulContent('legacy-2')).not.toContain('ended turn without replying');
  });
});
