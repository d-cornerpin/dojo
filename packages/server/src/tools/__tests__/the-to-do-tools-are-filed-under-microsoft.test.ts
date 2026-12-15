// The seven `tasks_*` tools are Microsoft To Do tools, so the group that holds them is named for
// Microsoft. The label is also a grant key: an agent's stored `$.grants.tools.categories` names the
// group by its text, so the rename has to carry the stored rows across with it.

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
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-todo-group', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { forgetAccessGrants, toolCategoryGranted } from '../../agent/access/read.js';
import { deriveLegacyGrants } from '../../agent/access/derive.js';
import { generateToolIndex, TOOL_CATEGORIES } from '../categories.js';
import { techniqueFamilies } from '../../memory/integration-status-lane.js';
import type { ToolDefinition } from '../../agent/tools/types.js';

const OLD_LABEL = 'Google Tasks';
const NEW_LABEL = 'Microsoft To Do';
const TODO_TOOLS = TOOL_CATEGORIES.find((c) => c.label === NEW_LABEL)?.tools ?? [];

const db = (): Database.Database => mockDb.current!;

/** An agent row whose stored grants name the group by its old text, the shape `writeGrants` writes. */
function insertAgentHoldingOldLabel(id: string): void {
  db().prepare(
    `INSERT INTO agents (id, name, status, classification, session_started_at)
     VALUES (?, ?, 'idle', 'ronin', '1970-01-01')`,
  ).run(id, id);
  const grants = deriveLegacyGrants(id);
  grants.tools.categories = [OLD_LABEL, 'Gmail'];
  db().prepare('UPDATE agents SET permissions = ? WHERE id = ?')
    .run(JSON.stringify({ grants }), id);
  forgetAccessGrants();
}

const storedCategories = (id: string): string[] | '*' => {
  const grants = JSON.parse(
    (db().prepare('SELECT permissions FROM agents WHERE id = ?').get(id) as { permissions: string }).permissions,
  ) as { grants: { tools: { categories: string[] | '*' } } };
  return grants.grants.tools.categories;
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  forgetAccessGrants();
});

describe('the To Do tools are filed under Microsoft', () => {
  it('an agent granted the group can call them after the chain relabels the stored grant', () => {
    insertAgentHoldingOldLabel('worker');
    // The stored grant names a group the index no longer has, so the call is refused until the chain
    // relabels it: that refusal is what 926 exists to undo.
    expect(storedCategories('worker')).toEqual([OLD_LABEL, 'Gmail']);
    expect(toolCategoryGranted('worker', 'tasks_create')).toBe(false);

    // A database at the previous version, so the chain runs the new step: the way
    // `migration-171-report-read-indexes.test.ts` rehearses a migration.
    db().prepare("DELETE FROM _migrations WHERE name = '926_todo_tools_filed_under_microsoft.sql'").run();
    runMigrations();
    forgetAccessGrants();

    expect(storedCategories('worker')).toEqual([NEW_LABEL, 'Gmail']);
    expect(toolCategoryGranted('worker', 'tasks_create')).toBe(true);
  });

  it('the index names the group by its new label and no longer by the old one', () => {
    const tools = TODO_TOOLS.map((name): ToolDefinition => ({ name, description: '', parameters: {} }));
    const index = generateToolIndex(tools, []);
    expect(index).toContain(`**${NEW_LABEL}:**`);
    expect(index).not.toContain(OLD_LABEL);
  });

  it('the status lane reads the group as the Microsoft family', () => {
    expect(techniqueFamilies('tasks_list')).toEqual(new Set(['microsoft']));
  });
});
