// The Microsoft Contacts group holds tools that change contacts, so its name says so. The name is also a grant
// key: an agent's stored `$.grants.tools.categories` holds it, so the rename carries the stored rows across.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { forgetAccessGrants, toolCategoryGranted } from '../../agent/access/read.js';
import { deriveLegacyGrants } from '../../agent/access/derive.js';
import { generateToolIndex } from '../categories.js';
import type { ToolDefinition } from '../../agent/tools/types.js';

const OLD_LABEL = 'Microsoft Contacts (read-only escape hatch into the Microsoft directory)';
const db = (): Database.Database => mockDb.current as Database.Database;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  forgetAccessGrants();
});

describe('the Microsoft Contacts group', () => {
  it('is not called read-only where an agent reads it', () => {
    const tool: ToolDefinition = { name: 'contacts_update', description: '', parameters: {} };
    const index = generateToolIndex([tool], []);
    expect(index).toContain('**Microsoft Contacts (the Microsoft directory: read and change):**');
    expect(index).not.toContain('read-only escape hatch');
  });

  it('stays granted to an agent whose stored grant names it by its old text', () => {
    db().prepare(
      `INSERT INTO agents (id, name, status, classification, session_started_at)
       VALUES ('worker', 'worker', 'idle', 'ronin', '1970-01-01')`,
    ).run();
    const grants = deriveLegacyGrants('worker');
    grants.tools.categories = [OLD_LABEL, 'Gmail'];
    db().prepare("UPDATE agents SET permissions = ? WHERE id = 'worker'").run(JSON.stringify({ grants }));

    // The database stands before the step, so the chain runs it.
    db().prepare("DELETE FROM _migrations WHERE name = '932_contacts_group_says_it_writes.sql'").run();
    runMigrations();
    forgetAccessGrants();

    expect(toolCategoryGranted('worker', 'contacts_update')).toBe(true);
    expect(toolCategoryGranted('worker', 'gmail_search')).toBe(true);
  });
});
