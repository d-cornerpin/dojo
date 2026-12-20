// The Ollama and the OpenAI-style requests carry the same tools in the same bytes: natively as function tools,
// or, for a model whose abilities lack tools, as the tool list appended to the instructions.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.mock('@anthropic-ai/sdk', async () => (await import('./fixtures/provider-wire.js')).fakeAnthropicModule());
vi.mock('../../providers/anthropic-sdk.js', async () => (await import('./fixtures/provider-wire.js')).fakeSdkModule());
vi.mock('../tools/surface.js', async () => (await import('./fixtures/provider-wire.js')).surfaceModule());
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, wire, db, bodyOf, FIXED_TOOLS } from './fixtures/provider-wire.js';
import { formatToolsForPrompt } from '../text-tool-fallback.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

const schema = '{"type":"object","properties":{"arg":{"type":"string"}},"required":["arg"]}';
const NATIVE = `"tools":[{"type":"function","function":{"name":"file_read","description":"The file_read tool.","parameters":${schema}}},`
  + `{"type":"function","function":{"name":"load_tool_docs","description":"The load_tool_docs tool.","parameters":${schema}}}]`;
const systemText = (): unknown => (bodyOf(0).messages as Array<{ content: unknown }>)[0].content;

describe.each(['ollama', 'compatible'] as const)('%s request tools', (form) => {
  it('a model with tools gets them natively, in these bytes, and no tool list in its instructions', async () => {
    await callOn(form, false);
    expect(wire.http[0].body).toContain(NATIVE);
    expect(systemText()).toBe('You are a helpful agent.');
  });

  it('a model without tools gets no tools field and the tool list appended to its instructions', async () => {
    db.current!.prepare('UPDATE models SET capabilities = ? WHERE id = ?').run('["text"]', `m-${form}`);
    await callOn(form, false);
    expect(bodyOf(0)).not.toHaveProperty('tools');
    expect(systemText()).toBe('You are a helpful agent.' + formatToolsForPrompt(FIXED_TOOLS.slice(0, 2)));
  });
});
