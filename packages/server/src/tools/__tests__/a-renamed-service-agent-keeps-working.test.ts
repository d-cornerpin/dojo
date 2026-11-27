// Service agents are resolved by configured id, never by display name:
// a rename loses nothing, and a user agent sharing a service name gains no tools and is not hidden.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-renamed-agent-test', 'dojo.db'),
  };
});

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache, getDashboardHiddenAgentIds } from '../../config/platform.js';
import {
  DREAMER_AGENT_ALWAYS_LOADED, SUB_AGENT_ALWAYS_LOADED, getAgentAlwaysLoadedTools,
} from '../tool-docs.js';
const db = (): Database.Database => mockDb.current!;

/** An agent row: the id the platform resolves by, and the name a user may change. */
function seedAgent(id: string, name: string, classification = 'ronin'): void {
  db().prepare(
    `INSERT INTO agents (id, name, status, classification, session_started_at)
     VALUES (?, ?, 'idle', ?, '1970-01-01')`,
  ).run(id, name, classification);
}
// Config is memoised and the real writers invalidate it, so a test write must too.
const setConfig = (key: string, value: string): void => {
  db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
  clearPlatformConfigCache();
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  clearPlatformConfigCache();   // a fresh DB is a fresh platform config
});

// The platform's own agent: renamed or re-keyed, it keeps the granted loadout.

describe('§1 a renamed service agent keeps the loadout the platform grants it', () => {
  it('RED BEFORE THE FIX: the Dreamer renamed to "Sandman" still gets the Dreamer loadout', () => {
    // The rename a user performs in Settings: the ROW keeps its id, the NAME changes.
    setConfig('dreamer_agent_id', 'dreamer');
    seedAgent('dreamer', 'Sandman');

    const got = getAgentAlwaysLoadedTools('dreamer');
    expect(got.sort(), 'a renamed Dreamer lost its granted tools — the name was the key')
      .toEqual([...DREAMER_AGENT_ALWAYS_LOADED].sort());
    // Per tool, so a failure names the missing grant.
    for (const tool of DREAMER_AGENT_ALWAYS_LOADED) expect(got).toContain(tool);
  });

  it('the default name still works — a rename is not required to be resolved', () => {
    setConfig('dreamer_agent_id', 'dreamer');
    seedAgent('dreamer', 'Dreamer');
    expect(getAgentAlwaysLoadedTools('dreamer').sort()).toEqual([...DREAMER_AGENT_ALWAYS_LOADED].sort());
  });

  it('a RE-KEYED Dreamer is resolved by its configured id, whatever it is called', () => {
    setConfig('dreamer_agent_id', 'night-shift');
    seedAgent('night-shift', 'Dozy');
    expect(getAgentAlwaysLoadedTools('night-shift').sort())
      .toEqual([...DREAMER_AGENT_ALWAYS_LOADED].sort());
  });
});

// A user agent named after a service agent gains nothing, and keeps its own loadout.

describe('§2 naming your own agent after a service agent grants it nothing', () => {
  it('RED BEFORE THE FIX: a user agent NAMED "Dreamer" does not get the Dreamer loadout', () => {
    setConfig('dreamer_agent_id', 'dreamer');
    seedAgent('dreamer', 'Dreamer');
    seedAgent('agent-77', 'Dreamer');           // the user's own, same name, different id

    const got = getAgentAlwaysLoadedTools('agent-77');
    expect(got.sort(), 'a user agent was handed the Dreamer loadout by naming itself after it')
      .toEqual([...SUB_AGENT_ALWAYS_LOADED].sort());
    // The privilege that must not travel by name: the Dreamer's vault tools.
    const dreamerOnly = DREAMER_AGENT_ALWAYS_LOADED.filter((t) => !SUB_AGENT_ALWAYS_LOADED.includes(t));
    expect(dreamerOnly.length, 'this clause is vacuous unless the loadouts differ').toBeGreaterThan(0);
    for (const tool of dreamerOnly) expect(got).not.toContain(tool);
  });

  it('and the impostor still gets its own classification\'s loadout — nothing is taken away', () => {
    setConfig('dreamer_agent_id', 'dreamer');
    seedAgent('agent-77', 'Dreamer', 'apprentice');
    expect(getAgentAlwaysLoadedTools('agent-77').sort()).toEqual([...SUB_AGENT_ALWAYS_LOADED].sort());
  });
});

// The dashboard-hidden set is resolved by configured id, never by display name.

describe('§2c the dashboard-hidden set is resolved by config id, never by display name', () => {
  it('RED BEFORE THE FIX: a user agent NAMED "Healer" is not hidden from the tracker', () => {
    setConfig('healer_agent_id', 'healer');
    setConfig('dreamer_agent_id', 'dreamer');
    setConfig('pm_agent_id', 'pm');
    seedAgent('healer', 'Healer');            // the real one, resolved by id
    seedAgent('agent-88', 'Healer');          // the user's own, same name, different id

    const hidden = getDashboardHiddenAgentIds();
    expect(hidden.has('healer'), 'the configured Healer is still hidden').toBe(true);
    expect(hidden.has('agent-88'),
      'a user agent called "Healer" was hidden from the tracker — its tasks vanish from the owner\'s view')
      .toBe(false);
  });

  it('RED BEFORE THE FIX: the same for a user agent named "Dreamer"', () => {
    setConfig('dreamer_agent_id', 'dreamer');
    seedAgent('dreamer', 'Dreamer');
    seedAgent('agent-99', 'Dreamer');
    const hidden = getDashboardHiddenAgentIds();
    expect(hidden.has('dreamer')).toBe(true);
    expect(hidden.has('agent-99')).toBe(false);
  });

  it('a RENAMED service agent stays hidden — the config arm is what does the work', () => {
    setConfig('healer_agent_id', 'healer');
    seedAgent('healer', 'Doc Holiday');
    expect(getDashboardHiddenAgentIds().has('healer')).toBe(true);
  });

  it('the set still holds all three roles, and still excludes the Trainer by charter', () => {
    for (const [k, v] of [['pm_agent_id', 'pm'], ['healer_agent_id', 'healer'], ['dreamer_agent_id', 'dreamer'],
      ['trainer_agent_id', 'trainer']]) setConfig(k, v);
    const hidden = getDashboardHiddenAgentIds();
    expect([...hidden].sort()).toEqual(['dreamer', 'healer', 'pm']);
  });
});
