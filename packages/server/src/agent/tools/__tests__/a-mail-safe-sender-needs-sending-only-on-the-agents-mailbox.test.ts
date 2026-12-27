// On the agent's mailbox a safe sender is answered, so the add needs sending on. On the owner's mailbox the
// list only decides whose mail wakes the agent, so it takes the add with sending off.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../work/row-authority.js', async (orig) => ({ ...(await orig<typeof import('../../../work/row-authority.js')>()), ownerAskedInThisTurn: () => ({ ok: true }) }));

const MAIN = 'agent-main';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'safe-sender-switch-'));
vi.stubEnv('DOJO_HOME', home);

const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolResultOf } = await import('../index.js');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES (?, 'main', 'idle', '{}', 'sensei', NULL)").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  const account = db.prepare('INSERT INTO google_accounts (id, kind, position, email, enabled, connected, watch_email, send_email) VALUES (?, ?, 1, ?, 1, 1, 1, 0)');
  account.run('g-agent', 'agent', 'agent@example.com');
  account.run('g-user', 'user', 'owner@example.com');
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const add = async (slot: 'agent' | 'user', address = 'friend@example.com') => toolResultOf(await executeTool(MAIN, { id: `call-${slot}`, name: 'add_safe_sender', arguments: {
  channel: 'gmail', slot, address, name: 'A Friend', user_quote: 'add my friend to the list',
} }));

describe('a mail safe sender with sending off', () => {
  it("is added to the owner's mailbox, and the answer promises no reply", async () => {
    const r = await add('user');
    expect(r.isError).toBe(false);
    expect(r.content).toContain('wakes you');
    expect(r.content).not.toContain('auto-route');
  });

  it('is added while the mailbox is not watched, and the answer names the switch that wakes', async () => {
    connection.getDb().prepare("UPDATE google_accounts SET watch_email = 0 WHERE id = 'g-user'").run();
    const r = await add('user', 'second@example.com');
    expect(r.isError).toBe(false);
    expect(r.content).toContain('"Monitor incoming email"');
    expect(r.content).not.toContain('wakes you');
  });

  it('is added while Gmail is off for the mailbox, and the answer names Gmail', async () => {
    connection.getDb().prepare(`UPDATE google_accounts SET watch_email = 1, enabled_services = '{"gmail":false}' WHERE id = 'g-user'`).run();
    const r = await add('user', 'third@example.com');
    expect(r.isError).toBe(false);
    expect(r.content).toContain('until the owner turns on Gmail for this mailbox');
    expect(r.content).not.toContain('wakes you');
  });

  it('is refused on the agent\'s mailbox, naming the switch', async () => {
    const r = await add('agent');
    expect(r.isError).toBe(true);
    expect(r.content).toContain('"The agent may send from this account"');
  });
});
