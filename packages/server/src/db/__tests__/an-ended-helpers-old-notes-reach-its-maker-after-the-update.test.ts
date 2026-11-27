// Notes an older version left under an ended helper (the setup helper's profile facts among them) go to the nearest
// living agent in its line of makers, else the main agent; persisted agents, agents nobody made and living helpers keep
// theirs; a second run changes nothing.
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('../connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runMigrations, migrationFileNames } from '../migrations.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { boxBefore901, upgrade, MAIN, HELPER, GONE } from './helpers/a-box-before-901.js';

const STEP = migrationFileNames().find((f) => f.includes('old_rows_take_todays_shape'))!;
const holder = (note: string): string =>
  (doneDb().prepare('SELECT agent_id FROM vault_entries WHERE id = ?').get(note) as { agent_id: string }).agent_id;

beforeAll(() => {
  boxBefore901();
  const db = doneDb();
  const agent = db.prepare('INSERT INTO agents (id, name, status, parent_agent, config, classification) VALUES (?, ?, ?, ?, ?, ?)');
  agent.run('setup-helper', 'Dreamer', 'terminated', MAIN, '{"persist":false}', 'ronin');
  agent.run('ended-maker', 'Planner', 'terminated', HELPER, '{}', 'apprentice');
  agent.run('ended-grandchild', 'Finder', 'terminated', 'ended-maker', '{}', 'apprentice');
  agent.run('orphaned', 'Stray', 'terminated', GONE, 'not json', 'apprentice');
  agent.run('ended-persisted', 'Keeper', 'terminated', MAIN, '{"persist":true}', 'apprentice');
  agent.run('live-helper', 'Worker', 'idle', MAIN, '{}', 'apprentice');
  const note = db.prepare("INSERT INTO vault_entries (id, agent_id, type, content) VALUES (?, ?, 'fact', 'The owner keeps bees.')");
  for (const [id, by] of [['n-setup', 'setup-helper'], ['n-grandchild', 'ended-grandchild'], ['n-orphaned', 'orphaned'],
    ['n-persisted', 'ended-persisted'], ['n-unmade', GONE], ['n-live', 'live-helper'], ['n-main', MAIN]]) note.run(id, by);
  db.prepare('DELETE FROM _migrations WHERE name = ?').run(STEP);
  upgrade();
});

describe("an ended helper's old notes reach its maker after the update", () => {
  it("the setup helper's facts go to the main agent that made it", () => {
    expect(holder('n-setup')).toBe(MAIN);
  });

  it('a helper whose maker also ended passes its notes up to the nearest living maker', () => {
    expect(holder('n-grandchild')).toBe(HELPER);
  });

  it('a helper whose makers are all gone passes its notes to the main agent', () => {
    expect(holder('n-orphaned')).toBe(MAIN);
  });

  it('a persisted agent, an agent nobody made, a living helper and the main agent keep their notes', () => {
    expect(holder('n-persisted')).toBe('ended-persisted');
    expect(holder('n-unmade')).toBe(GONE);
    expect(holder('n-live')).toBe('live-helper');
    expect(holder('n-main')).toBe(MAIN);
  });

  it('a second run changes nothing', () => {
    doneDb().prepare("UPDATE vault_entries SET updated_at = '2020-01-01 00:00:00'").run();
    doneDb().prepare('DELETE FROM _migrations WHERE name = ?').run(STEP);
    runMigrations();
    expect(doneDb().prepare("SELECT COUNT(*) AS c FROM vault_entries WHERE updated_at <> '2020-01-01 00:00:00'").get()).toEqual({ c: 0 });
  });
});
