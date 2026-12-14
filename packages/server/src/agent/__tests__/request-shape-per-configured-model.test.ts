// Pins the OpenAI request shape for each configured model class on the roster: the
// resolved base URL, the built messages, and the provider request knobs.
import { describe, it, expect } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type OpenAI from 'openai';
import { buildOpenAIMessages, resolveOpenAIBaseUrl, applyProviderRequestParams } from '../model.js';
import { contractForModel } from '../model-contract.js';

/** One configured model, in exactly the fields `getModelInfo` hands the dispatcher. */
interface RosterEntry {
  readonly label: string;
  readonly apiModelId: string;
  readonly providerBaseUrl: string | null;
  readonly providerType: string;
  readonly thinkingEnabled: boolean;
  readonly capabilities: string[];
}

const ROSTER: RosterEntry[] = [
  { label: 'deepseek-v4-flash (thinking on)', apiModelId: 'deepseek-v4-flash', providerBaseUrl: 'https://api.deepseek.com', providerType: 'openai-compatible', thinkingEnabled: true, capabilities: ['chat', 'code', 'tools', 'thinking'] },
  { label: 'deepseek-v4-pro (thinking off)', apiModelId: 'deepseek-v4-pro', providerBaseUrl: 'https://api.deepseek.com', providerType: 'openai-compatible', thinkingEnabled: false, capabilities: ['chat', 'code', 'tools', 'thinking'] },
  { label: 'openrouter minimax/minimax-m2.7 (thinking capable)', apiModelId: 'minimax/minimax-m2.7', providerBaseUrl: 'https://openrouter.ai/api', providerType: 'openai-compatible', thinkingEnabled: true, capabilities: ['tools', 'thinking'] },
  { label: 'openrouter google/gemini-2.5-flash-image (no thinking capability)', apiModelId: 'google/gemini-2.5-flash-image', providerBaseUrl: 'https://openrouter.ai/api', providerType: 'openai-compatible', thinkingEnabled: true, capabilities: ['vision', 'image_generation'] },
  { label: 'generic openai-compatible', apiModelId: 'some-local-model', providerBaseUrl: 'https://api.example.com', providerType: 'openai-compatible', thinkingEnabled: true, capabilities: ['tools', 'thinking'] },
  { label: 'openai default (no base url)', apiModelId: 'gpt-5-mini', providerBaseUrl: null, providerType: 'openai', thinkingEnabled: false, capabilities: ['tools'] },
];

// The fixture conversation: every assistant arm the builder has, with and without stored reasoning.
const FIXTURE_MESSAGES: Array<{ role: 'user' | 'assistant'; content: string | Anthropic.ContentBlockParam[]; reasoningContent?: string }> = [
  { role: 'user', content: 'What is the weather and then summarise it?' },
  { role: 'assistant', content: 'On it — checking now.', reasoningContent: 'R-PLAIN-STRING' },
  { role: 'assistant', content: 'A plain line with no stored reasoning at all.' },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Looking it up.' },
      { type: 'tool_use', id: 'call_1', name: 'web_search', input: { q: 'weather' } },
    ] as unknown as Anthropic.ContentBlockParam[],
    reasoningContent: 'R-TOOLCALL',
  },
  {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'It is 18C and raining.' }] as unknown as Anthropic.ContentBlockParam[],
  },
  {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'call_2', name: 'get_current_time', input: {} }] as unknown as Anthropic.ContentBlockParam[],
  },
  {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'call_2', content: '12:05' }] as unknown as Anthropic.ContentBlockParam[],
  },
  {
    role: 'assistant',
    content: [{ type: 'text', text: 'Block content, text only, no tool call.' }] as unknown as Anthropic.ContentBlockParam[],
    reasoningContent: 'R-BLOCK-TEXT-ONLY',
  },
  { role: 'user', content: 'Thanks.' },
];

const SYSTEM_PROMPT = 'You are a test agent.\nBe brief.';

async function shapeFor(entry: RosterEntry): Promise<unknown> {
  const contract = contractForModel(entry);
  const messages = await buildOpenAIMessages(
    SYSTEM_PROMPT,
    FIXTURE_MESSAGES,
    'test-agent',
    contract,
  );
  const requestParams = {
    model: entry.apiModelId,
    messages: [],
    stream: true,
  } as unknown as OpenAI.ChatCompletionCreateParams;
  applyProviderRequestParams(requestParams, contract, {
    supportsThinking: entry.capabilities.includes('thinking'),
    thinkingEnabled: entry.thinkingEnabled,
    cacheKey: 'test-agent',
  });
  const { model: _m, messages: _msgs, stream: _s, ...extras } = requestParams as unknown as Record<string, unknown>;
  return {
    label: entry.label,
    baseUrl: resolveOpenAIBaseUrl(entry.providerBaseUrl) ?? null,
    messages,
    extras,
  };
}

describe('HL1 — the request shape is byte-identical per configured model', () => {

  it('covers every branch the golden is meant to hold still', async () => {
    const shapes = (await Promise.all(ROSTER.map(shapeFor))) as Array<{
      label: string; baseUrl: string | null;
      messages: Array<Record<string, unknown>>;
      extras: Record<string, unknown>;
    }>;
    const byLabel = new Map(shapes.map((s) => [s.label, s]));

    // The bare-host rule: DeepSeek keeps its root, everyone else gets /v1.
    expect(byLabel.get('deepseek-v4-flash (thinking on)')!.baseUrl).toBe('https://api.deepseek.com');
    expect(byLabel.get('generic openai-compatible')!.baseUrl).toBe('https://api.example.com/v1');
    expect(byLabel.get('openai default (no base url)')!.baseUrl).toBeNull();

    expect(byLabel.get('deepseek-v4-flash (thinking on)')!.extras).toEqual({ thinking: { type: 'enabled' } });
    expect(byLabel.get('deepseek-v4-pro (thinking off)')!.extras).toEqual({ thinking: { type: 'disabled' } });
    expect(byLabel.get('openrouter minimax/minimax-m2.7 (thinking capable)')!.extras)
      .toEqual({ extra_body: { reasoning: { enabled: true } } });
    expect(byLabel.get('openrouter google/gemini-2.5-flash-image (no thinking capability)')!.extras).toEqual({});
    expect(byLabel.get('generic openai-compatible')!.extras).toEqual({});
    expect(byLabel.get('openai default (no base url)')!.extras).toEqual({ prompt_cache_key: 'test-agent' });

    // The system message's cache marker: OpenRouter gets the explicit block form.
    expect(byLabel.get('openrouter minimax/minimax-m2.7 (thinking capable)')!.messages[0].content)
      .toEqual([{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }]);
    expect(byLabel.get('deepseek-v4-flash (thinking on)')!.messages[0].content).toBe(SYSTEM_PROMPT);
  });
});
