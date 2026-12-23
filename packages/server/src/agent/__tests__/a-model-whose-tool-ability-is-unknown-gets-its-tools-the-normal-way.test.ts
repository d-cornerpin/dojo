// "chat" is an old label that says nothing about tools: such a model is sent function tools, not a written list.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, db, bodyOf } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe('a model whose tool ability is unknown gets its tools the normal way', () => {
  it.each([
    ['ollama', '["chat"]'],
    ['compatible', '["chat","code"]'],
  ] as const)('on %s a model marked %s is sent a tools field and no written list', async (form, list) => {
    db.current!.prepare('UPDATE models SET capabilities = ? WHERE id = ?').run(list, `m-${form}`);
    await callOn(form, false);
    expect(Array.isArray(bodyOf(0).tools)).toBe(true);
    expect(JSON.stringify(bodyOf(0).messages)).not.toContain('## Available Tools');
  });
});
