// The owner's `status` text names who is busy: `none busy` when no agent runs, and `busy: <name>` for a live run.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({ ...(await orig<typeof import('../imessage-run.js')>()), getImsgPath: () => null, runMessagesProgram: runMock }));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { activeRuns } from '../../agent/shared-state.js';
import { processInboundIMessage } from '../imessage-inbound.js';

const OWNER = '+12025550198';
const NAME = 'Primary';
const status = () =>
  processInboundIMessage({ sender: OWNER, cleanedText: 'status', advanceRowId: null, wakeAgent: false });

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, config, classification)
              VALUES (?, ?, 'm', 'idle', '{}', 'sensei')`).run(getPrimaryAgentId(), NAME);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
});

beforeEach(() => {
  activeRuns.clear();
});

describe('the status text names who is busy', () => {
  it('says none busy when no agent is running', async () => {
    expect((await status()).reply).toContain('none busy');
  });

  it('names the agent with a live run', async () => {
    activeRuns.add(getPrimaryAgentId());
    const reply = (await status()).reply;
    expect(reply).toContain('busy: ');
    expect(reply).toContain(NAME);
  });
});
