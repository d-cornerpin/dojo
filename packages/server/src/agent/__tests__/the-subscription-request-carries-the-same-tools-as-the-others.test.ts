// The subscription request carries the same tools as the Ollama and the OpenAI-style requests: one rule,
// asked in one place, answers which tools a request carries.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire, bodyOf, resetWire } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('subscription request tools', () => {
  it('the subscription request carries exactly the names the Ollama request carries', async () => {
    await callOn('ollama', false);
    const ollamaNames = ((bodyOf(0).tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
    resetWire();
    await callOn('sdk', false);
    const sdkNames = ((wire.sdk[0].tools ?? []) as Array<{ name: string }>).map((t) => t.name);
    expect(sdkNames).toEqual(ollamaNames);
    expect(sdkNames).toEqual(['file_read', 'load_tool_docs']);
  });
});
