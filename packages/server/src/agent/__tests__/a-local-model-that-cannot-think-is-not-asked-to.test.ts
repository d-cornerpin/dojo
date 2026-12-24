// Ollama refuses `think: true` for a model without the ability, so only a model that has it is asked.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, bodyOf, db } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('the think switch on a local model', () => {
  it.each([['["text","tools"]', false], ['["text","tools","thinking"]', true]] as const)('capabilities %s: think is %s', async (capabilities, think) => {
    db.current!.prepare("UPDATE models SET capabilities = ? WHERE id = 'm-ollama'").run(capabilities);
    await callOn('ollama', false);
    expect(bodyOf(0).think).toBe(think);
  });
});
