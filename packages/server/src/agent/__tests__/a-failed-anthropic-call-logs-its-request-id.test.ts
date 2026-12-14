// A failed Anthropic call carries the provider's own request id into the failure's log entry, so the
// failure can be traced with the provider afterwards.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire } from './fixtures/provider-wire.js';
import { setLogBroadcast } from '../../logger.js';
import { AgentError } from '../errors.js';
import type { LogEntry } from '@dojo/shared';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a failed Anthropic call logs its request id', () => {
  it('the failure entry carries the request id the provider answered with', async () => {
    const entries: LogEntry[] = [];
    setLogBroadcast((entry) => { entries.push(entry); });
    try {
      wire.anthropicReplies.push({ status: 500, headers: { 'request-id': 'req_example_1' } });
      await expect(callOn('anthropic', false)).rejects.toBeInstanceOf(AgentError);
    } finally {
      setLogBroadcast(() => {});
    }
    const failed = entries.find((e) => e.message.startsWith('Model call failed'));
    expect(failed?.meta?.requestId).toBe('req_example_1');
  });
});
