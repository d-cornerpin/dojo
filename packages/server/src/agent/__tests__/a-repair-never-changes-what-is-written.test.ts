// The repair of a model's broken tool arguments drops a trailing comma only outside strings.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a repaired tool call', () => {
  it('keeps the commas inside the words being written', async () => {
    wire.replies.push({ toolCall: { name: 'file_read', args: '{"arg":"keep ,] and ,} here","more":[1,2, ],}' } });
    const r = await (await import('../model.js')).callModel({
      agentId: 'a-compatible', modelId: 'm-compatible', messages: structuredClone(HISTORY), systemPrompt: 's',
    });
    expect(r.toolCalls[0].arguments).toEqual({ arg: 'keep ,] and ,} here', more: [1, 2] });
  });
});
