// Text cut in the middle of an emoji is healed in the request, on every way out; sound text leaves as it is.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, sentBodies, HISTORY } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const CUT = 'party \u{1F389}'.slice(0, -1);

describe.each(['anthropic', 'compatible', 'ollama', 'sdk'] as const)('the %s request', (form) => {
  it('holds no half character, in the instructions or in a message', async () => {
    await callOn(form, false, [...HISTORY.slice(0, 4), { role: 'user', content: [{ type: 'text', text: `${CUT} whole \u{1F389}` }] }], `Rules ${CUT}`);
    const body = sentBodies(form).join('');
    expect(body).not.toMatch(/\\ud[89a-f]/i);   // JSON writes half a character as its escape
    expect(body).toContain('party \uFFFD whole \u{1F389}');
    expect(body).toContain('Rules party \uFFFD');
  });
});
