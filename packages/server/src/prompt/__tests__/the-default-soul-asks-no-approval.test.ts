// The default soul holds identity and voice only: no line asks for confirmation or approval before an action,
// the chosen style lands before Rules, and the owner's own rules land under Rules and reach a helper.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import realOs from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

// A scratch home per run and per worker, made the way the other soul tests of this folder make theirs.
const TEST_HOME_ROOT = process.env.DOJO_TEST_HOME_ROOT && process.env.DOJO_TEST_HOME_ROOT !== ''
  ? process.env.DOJO_TEST_HOME_ROOT
  : path.join(realOs.tmpdir(), 'dojo-test-homes', 'orphan-run');
const WORKER_ID = process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? 'x';
const HOME_DIR_NAME = `default-soul-w${WORKER_ID}-${process.pid}`;

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const root = process.env.DOJO_TEST_HOME_ROOT && process.env.DOJO_TEST_HOME_ROOT !== ''
    ? process.env.DOJO_TEST_HOME_ROOT
    : p.join(o.tmpdir(), 'dojo-test-homes', 'orphan-run');
  const worker = process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? 'x';
  const dir = p.join(root, `default-soul-w${worker}-${process.pid}`);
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
import { getSoulContent } from '../assembler.js';
import { composePrimarySoul, OOBE_STYLE_GUIDES } from '../oobe-soul.js';
import { identityRouter } from '../../gateway/routes/identity.js';

const HOME = path.join(TEST_HOME_ROOT, HOME_DIR_NAME);
const PROMPTS = path.join(HOME, '.dojo', 'prompts');
const PRIMARY = 'primary-one';
const HELPER = 'helper-one';
const STYLES = ['casual', 'balanced', 'formal'];
// Words that tell the reader to get a yes before it acts.
const ASKS_FIRST = /confirm|approv|permission|ask (first|before)/i;

function seedAgent(id: string, name: string): void {
  mockDb.current!.prepare("INSERT INTO agents (id, name, status, charter) VALUES (?, ?, 'idle', NULL)").run(id, name);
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
  setConfig('primary_agent_name', 'Dojo Master');
  setConfig('pm_agent_id', 'pm-one');
  setConfig('pm_agent_name', 'Dojo Planner');
  setConfig('trainer_agent_id', 'trainer-one');
  setConfig('trainer_agent_name', 'Dojo Trainer');
  setConfig('healer_agent_id', 'healer');
  setConfig('healer_agent_name', 'Healer');
  setConfig('owner_name', 'the owner');
  const platform = await import('../../config/platform.js');
  platform.clearPlatformConfigCache();
  seedAgent(PRIMARY, 'Dojo Master');
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('the default soul asks no approval', () => {
  it.each(STYLES)('the soul composed with the %s style asks for no confirmation or approval', (style) => {
    expect(composePrimarySoul({ communicationStyle: style, rules: '' })).not.toMatch(ASKS_FIRST);
  });

  it('a fresh main agent with no SOUL.md reads a soul that asks for none', () => {
    const soul = getSoulContent(PRIMARY);
    expect(soul).toContain('You are Dojo Master, an AI agent running on the DOJO Agent Platform.');
    expect(soul).not.toMatch(ASKS_FIRST);
  });

  it.each(STYLES)('the %s style lands inside Communication Style, before Rules', (style) => {
    const soul = composePrimarySoul({ communicationStyle: style, rules: '' });
    expect(soul.indexOf(OOBE_STYLE_GUIDES[style])).toBeGreaterThan(soul.indexOf('## Communication Style'));
    expect(soul.indexOf(OOBE_STYLE_GUIDES[style])).toBeLessThan(soul.indexOf('\n## Rules\n'));
  });

  it('a rule the owner typed in setup lands under Rules and is the only standing rule a helper receives', () => {
    const soul = composePrimarySoul({ communicationStyle: 'formal', rules: 'Always cc the shop mailbox.' });
    expect(soul.indexOf('Always cc the shop mailbox.')).toBeGreaterThan(soul.indexOf('\n## Rules\n'));
    fs.writeFileSync(path.join(PROMPTS, 'SOUL.md'), soul, 'utf-8');
    seedAgent(HELPER, 'Scout');
    expect(getSoulContent(HELPER)).toContain(
      "# Owner's standing rules (apply to every agent acting on the owner's behalf)\n\nAlways cc the shop mailbox.\n\n(Your reporting rules above",
    );
  });

  it('a rule pasted into setup under its own heading, with a section after Rules, still reaches a helper', async () => {
    fs.writeFileSync(path.join(PROMPTS, 'SOUL.md'), '# Me\n\n## Rules\nBe brief.\n\n## Notes\nMine.\n', 'utf-8');
    await identityRouter.request('/identity/generate', {
      method: 'POST', body: JSON.stringify({ restyle: true, rules: '## Invoices\nFile them in the blue folder.' }),
    });
    seedAgent(HELPER, 'Scout');
    expect(getSoulContent(HELPER)).toContain('Be brief.\n### Invoices\nFile them in the blue folder.\n');
    expect(getSoulContent(PRIMARY)).toContain('\n## Notes\nMine.');
  });
});
