// A server that reports no token counts is billed on the estimate of the request sent: the instructions once.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire, db } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a reply without usage', () => {
  it('records the input estimate of this very request', async () => {
    wire.replies.push({ text: 'Fine.', usage: null });
    await callOn('compatible', false, undefined, 'Long instructions. '.repeat(400));
    const row = db.current!.prepare('SELECT input_tokens, estimated_input_tokens FROM cost_records ORDER BY rowid DESC LIMIT 1')
      .get() as { input_tokens: number; estimated_input_tokens: number };
    expect(row.input_tokens).toBe(row.estimated_input_tokens);
  });
});
