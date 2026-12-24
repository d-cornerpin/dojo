// The texted status reads free memory where the dashboard does, which counts what macOS can take back at once.
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('../imessage-run.js', async (orig) => ({ ...(await orig<typeof import('../imessage-run.js')>()), getImsgPath: () => null, runMessagesProgram: vi.fn(async () => '') }));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: vi.fn() }));
vi.mock('../resource-monitor.js', async (orig) => ({
  ...(await orig<typeof import('../resource-monitor.js')>()),
  getResourceInfo: () => ({ memory: { total: 131072, used: 61072, free: 70000 }, cpu: { loadAvg: [0, 0, 0] } }),
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { processInboundIMessage } from '../imessage-inbound.js';

const OWNER = '+12025550198';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
});

describe('the texted status', () => {
  it('gives the free memory the dashboard would', async () => {
    const out = await processInboundIMessage({ sender: OWNER, cleanedText: 'status', advanceRowId: null, wakeAgent: false });
    expect(out.reply).toContain('Memory: 70000MB free / 131072MB total');
  });
});
