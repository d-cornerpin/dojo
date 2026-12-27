// Over the daily limit a call goes to a free model: when its window is smaller, the briefing is dropped there and the
// question still gets its answer, because the messages keep their lanes on the way.
import { it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendAlert: async () => undefined }));

import { db, useProviderWire, sentBodies } from './fixtures/provider-wire.js';
import { invalidateDailySpendCache } from '../../costs/spend.js';
import { tagMessageLane } from '../../memory/message-lane-tag.js';
import { callModel } from '../model.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

it('drops the briefing and asks the question', async () => {
  db.current!.exec(`UPDATE models SET context_window = 400000 WHERE id = 'm-anthropic';
    UPDATE models SET input_cost_per_m = 0, output_cost_per_m = 0 WHERE id = 'm-ollama';
    INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at)
      VALUES ('c', 'a-anthropic', 'm-anthropic', 'p-anthropic', 0, 0, 30, datetime('now'));`);
  invalidateDailySpendCache();
  await callModel({
    agentId: 'a-anthropic', modelId: 'm-anthropic', systemPrompt: 'You are a helpful agent.',
    messages: [
      { role: 'user', content: 'An opening.' },
      tagMessageLane({ role: 'user' as const, content: 'briefing '.repeat(40_000) }, 'lane.briefing'),
      tagMessageLane({ role: 'user' as const, content: 'The live question.' }, 'lane.fresh-tail'),
    ],
  });
  const [body] = sentBodies('ollama');
  expect(body).toContain('The live question.');
  expect(body).not.toContain('briefing briefing');
});
