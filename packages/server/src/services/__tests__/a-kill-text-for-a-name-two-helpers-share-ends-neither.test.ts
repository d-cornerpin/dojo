// "kill <name>" for a name two live helpers bear ends neither and answers with their ids; "kill <id>" ends the one.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';

const calls = vi.hoisted(() => ({ terminateAgent: vi.fn() }));
vi.mock('../../agent/spawner.js', async (orig) => ({ ...(await orig<typeof import('../../agent/spawner.js')>()), terminateAgent: calls.terminateAgent }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { handleIMCommand } from '../imessage-commands.js';

const OWNER = '+12025550198';
const FIRST = randomUUID();
const SECOND = randomUUID();

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  for (const id of [FIRST, SECOND]) {
    getDb().prepare(`INSERT INTO agents (id, name, status, classification, created_at, updated_at)
      VALUES (?, 'Scout', 'idle', 'apprentice', datetime('now'), datetime('now'))`).run(id);
  }
});

describe('a kill text for a shared name', () => {
  it('ends neither and names both with their ids', async () => {
    const reply = await handleIMCommand('kill scout', OWNER);
    expect(reply).toContain(FIRST);
    expect(reply).toContain(SECOND);
    expect(reply).toContain('Text "kill <id>"');
    expect(calls.terminateAgent).not.toHaveBeenCalled();
  });

  it('the id then ends that one', async () => {
    await handleIMCommand(`kill ${SECOND}`, OWNER);
    expect(calls.terminateAgent.mock.calls.map((c) => c[0])).toEqual([SECOND]);
  });
});
