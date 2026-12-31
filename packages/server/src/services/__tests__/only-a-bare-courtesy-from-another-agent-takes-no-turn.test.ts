// A text from a contact marked as an agent that is nothing but a courtesy is stored and takes no turn, so two agents do
// not thank each other for ever. Any other text from it wakes the agent. imsg/osascript are mocks.
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => null,
  runMessagesProgram: vi.fn(async () => ''),
}));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../gateway/ws.js')>()), broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { processInboundIMessage } from '../imessage-inbound.js';

const PEER = '+14045550102';

beforeAll(() => {
  runMigrations();
  const db = getDb();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')").run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: PEER, name: 'Peer', sharing_level: 'dont_overshare', is_agent: true }]));
});

it.each([
  ['Sounds good, talk soon!', false],
  ["On it. I'll let you know when it's done.", true],
  ["Done, that's all wrapped up.", true],
])('%s wakes the agent: %s', async (text, wakes) => {
  const result = await processInboundIMessage({ sender: PEER, cleanedText: text, advanceRowId: null, wakeAgent: true, externalMessageId: `GUID-${text}` });
  expect(result).toMatchObject({ outcome: 'dispatched', wakes });
  const stored = getDb().prepare('SELECT COUNT(*) FROM messages WHERE external_message_id = ?').pluck().get(`GUID-${text}`);
  expect(stored).toBe(1);
});
