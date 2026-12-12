// A helper's destructive call that waits for approval is a hold: it carries no error code.
// When the approval request cannot be filed nothing waits, so that result is a permission refusal by its code.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../approval-decision.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), deliverGateWake: async () => true }));

const MAIN = 'agent-main';
const HELPER = 'agent-helper';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'unfiled-hold-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../../../db/connection.js');
const migrations = await import('../../../../../db/migrations.js');
const platform = await import('../../../../../config/platform.js');
const { recordDispatchAndHold } = await import('../dispatch-bookkeeping.js');
const { initState } = await import('../../../state.js');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  const wide = JSON.stringify({ file_read: '*', file_write: '*', exec_allow: ['echo', 'tee'], exec_deny: [], shell_allow: ['echo', 'tee'], shell_deny: [], network_domains: 'none', max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [] });
  const add = db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions, spawn_depth, created_by) VALUES (?, ?, 'idle', '{}', ?, ?, 1, 'agent-main')");
  add.run(MAIN, 'main', 'sensei', null);
  add.run(HELPER, 'helper', 'apprentice', wide);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
});
afterAll(() => { connection.closeDb(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

/** The helper's write onto a login-key file, through the dispatch step where the hold lives: the call's result. */
const heldWrite = async () => {
  const state = initState({
    agentId: HELPER, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test',
    turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  });
  const args = { path: path.join(home, '.ssh', 'authorized_keys'), content: 'ssh-ed25519 FAKEKEY someone@example.com' };
  return (await recordDispatchAndHold(state, { id: 'tc-1', name: 'file_write', arguments: args } as never, { agentId: HELPER, db: connection.getDb() } as never)).refusal;
};

describe('a hold that could not be filed is a refusal', () => {
  it('a filed hold waits for approval and carries no error code', async () => {
    const held = await heldWrite();
    expect(held?.content).toContain('[HELD by engine');
    expect(held?.errorCode).toBeUndefined();
  });

  it('when the request cannot be filed, the result is a permission refusal by its code', async () => {
    connection.getDb().exec('DROP TABLE destructive_approvals');
    const refused = await heldWrite();
    expect(refused?.content).toContain('could not be filed');
    expect(refused?.errorCode).toBe('PERMISSION_DENIED');
  });
});
