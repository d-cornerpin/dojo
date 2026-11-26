// A Healer card left approved and unapplied at start (a restart cut its run, or an older version left it) is closed as
// failed with a plain reason, and its call is not run. Through the start-up recovery sweep.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/__tests__/helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const ran = vi.hoisted(() => vi.fn());
vi.mock('../../agent/tools/index.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), executeTool: ran }));

import { runMigrations } from '../../db/migrations.js';
import { runStartupRecoverySweep } from '../../agent/runtime.js';
import { freshAgentsDb, testDb, HELPER } from '../../agent/__tests__/helpers/agent-requests.js';

beforeEach(() => {
  freshAgentsDb(runMigrations);
  testDb().prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, agent_id, approval_token, approval_signature, approval_args_json)
    VALUES ('p-1', 'destructive_action', 'warning', 't', 'd', 'Delete /tmp/x', 'approved', ?, 'tok', 'exec:{}', '{"argv":["rm","/tmp/x"]}')`).run(HELPER);
});

describe('an approved change a restart cut is closed as failed', () => {
  it('the card reads failed with its reason, is not applied, and nothing runs', () => {
    runStartupRecoverySweep();
    const row = testDb().prepare("SELECT status, applied_at, result_summary FROM healer_proposals WHERE id = 'p-1'").get() as Record<string, unknown>;
    expect(row).toMatchObject({ status: 'failed', applied_at: null });
    expect(String(row.result_summary)).toMatch(/restarted before this approved change was confirmed as run/);
    expect(ran).not.toHaveBeenCalled();
  });
});
