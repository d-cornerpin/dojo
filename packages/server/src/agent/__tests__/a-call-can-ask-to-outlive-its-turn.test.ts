// A model call that asks for the background scope is registered there, so a turn's end never cuts it;
// a call that does not ask stays in the turn's scope.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, wire, HISTORY } from './fixtures/provider-wire.js';
import { countAbortable, type AbortScope } from '../shared-state.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

async function backgroundCountDuring(abortScope?: AbortScope): Promise<number> {
  const { callModel } = await import('../model.js');
  let seen = -1;
  wire.replies.push({ text: 'READY' });
  await callModel({
    agentId: 'a-compatible', modelId: 'm-compatible', messages: structuredClone(HISTORY),
    systemPrompt: 'You are being tested.', abortScope,
    onChunk: () => { seen = countAbortable('a-compatible', 'background'); },
  });
  return seen;
}

describe('a call can ask to outlive its turn', () => {
  it('a call with the background scope is registered there while it streams', async () => {
    expect(await backgroundCountDuring('background')).toBe(1);
  });

  it('a call without a scope is not in the background scope', async () => {
    expect(await backgroundCountDuring()).toBe(0);
  });
});
