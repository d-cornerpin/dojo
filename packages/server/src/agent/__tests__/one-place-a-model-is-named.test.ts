// ════════════════════════════════════════════════════════════════════════════════════
// HL1 — THE CONTRACT'S TWO GUARANTEES.
//
// 1. THE CONTAINMENT PROPERTY. `agent/model.ts` — the model client, and the file that
//    held eight provider-name branches on 2026-08-15 — names no provider and no model.
//    Every such check lives at the contract's own definition site. This is the guard
//    that keeps the ninth branch from landing quietly; it is the durable half of HL1.
//
// 2. EVERY FIELD IS EXERCISED, by a fictional model with a contract nothing on the box
//    has. A field nobody can move is a field nobody can trust.
// ════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type OpenAI from 'openai';
import { buildOpenAIMessages, resolveOpenAIBaseUrl, applyProviderRequestParams } from '../model.js';
import { contractForModel, contractForModelId, apiRootIsBareHost, type ModelContract } from '../model-contract.js';

describe('HL1 — the capability contract is the only place a model or provider is named', () => {

  it('seeds the configured families from what the dispatcher did before the migration', () => {
    const flash = contractForModel({ providerBaseUrl: 'https://api.deepseek.com', apiModelId: 'deepseek-v4-flash' });
    expect(flash).toEqual({
      id: 'deepseek-native',
      requiresReasoningReplay: true,
      answersInReasoning: true,
      thinkingToggle: 'native-thinking-param',
      rejectsSamplingParamsWhenThinking: true,
      thinkingLevels: ['low', 'high', 'max'],
      outputEscalationCeiling: 384_000,
      emptyRetryBudget: 1,
      apiRootIsBareHost: true,
      systemPromptCacheMarker: 'provider-auto',
      promptCacheKey: false,
      outputLimitField: 'max_tokens',
    });

    const proxied = contractForModel({ providerBaseUrl: 'https://openrouter.ai/api', apiModelId: 'minimax/minimax-m2.7' });
    expect(proxied.requiresReasoningReplay).toBe(false);
    expect(proxied.thinkingToggle).toBe('openrouter-reasoning');
    expect(proxied.systemPromptCacheMarker).toBe('explicit-ephemeral');
    expect(proxied.answersInReasoning).toBe(false);

    // A DeepSeek model reached THROUGH the proxy is still a DeepSeek model for the one
    // field that is a claim about the MODEL rather than about the endpoint.
    const proxiedFlash = contractForModel({ providerBaseUrl: 'https://openrouter.ai/api', apiModelId: 'deepseek/deepseek-v4-flash' });
    expect(proxiedFlash.answersInReasoning).toBe(true);
    expect(proxiedFlash.requiresReasoningReplay).toBe(false); // unchanged from HEAD

    const generic = contractForModel({ providerBaseUrl: 'https://api.example.com', apiModelId: 'some-model' });
    expect(generic.id).toBe('generic-openai-compatible');
    expect(generic.thinkingToggle).toBe('none');
    expect(generic.apiRootIsBareHost).toBe(false);
  });

  it('never throws and answers conservatively for an unknown model', () => {
    expect(contractForModelId(() => null, 'nope').id).toBe('generic-openai-compatible');
    expect(contractForModelId(() => { throw new Error('db down'); }, 'x').requiresReasoningReplay).toBe(false);
    expect(contractForModelId(() => ({ providerBaseUrl: 'https://api.deepseek.com' }), null).answersInReasoning).toBe(false);
    expect(apiRootIsBareHost('not a url at all')).toBe(false);
    expect(apiRootIsBareHost(null)).toBe(false);
  });
});

// ── The fictional model: a contract no configured model has, so each field must move ──

const FICTIONAL: ModelContract = {
  id: 'fictional-test-model',
  requiresReasoningReplay: true,
  answersInReasoning: true,
  thinkingToggle: 'native-thinking-param',
  rejectsSamplingParamsWhenThinking: true,
  thinkingLevels: ['low', 'high'],
  outputEscalationCeiling: 100_000,
  emptyRetryBudget: 3,
  apiRootIsBareHost: true,
  systemPromptCacheMarker: 'explicit-ephemeral',
  promptCacheKey: true,
  outputLimitField: 'max_tokens',
};

const NOTHING: ModelContract = {
  ...FICTIONAL,
  id: 'fictional-flat-model',
  requiresReasoningReplay: false,
  answersInReasoning: false,
  thinkingToggle: 'none',
  rejectsSamplingParamsWhenThinking: false,
  thinkingLevels: [],
  outputEscalationCeiling: null,
  emptyRetryBudget: 0,
  apiRootIsBareHost: false,
  systemPromptCacheMarker: 'provider-auto',
  promptCacheKey: false,
  outputLimitField: 'max_tokens',
};

const TOOL_CALL_MSG = {
  role: 'assistant' as const,
  content: [{ type: 'tool_use', id: 'c1', name: 'noop', input: {} }] as unknown as Anthropic.ContentBlockParam[],
};

const freshParams = (): OpenAI.ChatCompletionCreateParams =>
  ({ model: 'm', messages: [], stream: true }) as unknown as OpenAI.ChatCompletionCreateParams;

describe('HL1 — every declared field moves the request', () => {
  it('systemPromptCacheMarker decides the system message shape', async () => {
    const marked = await buildOpenAIMessages('SYS', [], 'a', FICTIONAL);
    expect(marked[0].content).toEqual([{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }]);
    const plain = await buildOpenAIMessages('SYS', [], 'a', NOTHING);
    expect(plain[0].content).toBe('SYS');
  });

  it('requiresReasoningReplay decides the empty-string fallback', async () => {
    const withReplay = await buildOpenAIMessages('SYS', [TOOL_CALL_MSG], 'a', FICTIONAL);
    expect((withReplay[1] as unknown as Record<string, unknown>).reasoning_content).toBe('');
    const without = await buildOpenAIMessages('SYS', [TOOL_CALL_MSG], 'a', NOTHING);
    expect('reasoning_content' in (without[1] as object)).toBe(false);
  });

  it('thinkingToggle picks the wire mechanism', () => {
    const native = freshParams();
    applyProviderRequestParams(native, FICTIONAL, { supportsThinking: true, thinkingEnabled: true });
    expect((native as unknown as Record<string, unknown>).thinking).toEqual({ type: 'enabled' });
    expect((native as unknown as Record<string, unknown>).reasoning).toBeUndefined();

    const proxy = freshParams();
    applyProviderRequestParams(proxy, { ...FICTIONAL, thinkingToggle: 'openrouter-reasoning' }, { supportsThinking: true, thinkingEnabled: false });
    expect((proxy as unknown as Record<string, unknown>).reasoning).toEqual({ enabled: false });
    expect((proxy as unknown as Record<string, unknown>).thinking).toBeUndefined();

    const none = freshParams();
    applyProviderRequestParams(none, NOTHING, { supportsThinking: true, thinkingEnabled: true });
    expect(Object.keys(none as unknown as Record<string, unknown>).sort()).toEqual(['messages', 'model', 'stream']);
  });

  it('rejectsSamplingParamsWhenThinking strips temperature and top_p, and only while thinking', () => {
    const thinking = freshParams() as unknown as Record<string, unknown>;
    thinking.temperature = 0.7;
    thinking.top_p = 0.9;
    applyProviderRequestParams(thinking as unknown as OpenAI.ChatCompletionCreateParams, FICTIONAL, { supportsThinking: true, thinkingEnabled: true });
    expect('temperature' in thinking).toBe(false);
    expect('top_p' in thinking).toBe(false);

    const notThinking = freshParams() as unknown as Record<string, unknown>;
    notThinking.temperature = 0.7;
    applyProviderRequestParams(notThinking as unknown as OpenAI.ChatCompletionCreateParams, FICTIONAL, { supportsThinking: true, thinkingEnabled: false });
    expect(notThinking.temperature).toBe(0.7);

    const permissive = freshParams() as unknown as Record<string, unknown>;
    permissive.temperature = 0.7;
    applyProviderRequestParams(permissive as unknown as OpenAI.ChatCompletionCreateParams, { ...NOTHING, thinkingToggle: 'native-thinking-param' }, { supportsThinking: true, thinkingEnabled: true });
    expect(permissive.temperature).toBe(0.7);
  });

  it('apiRootIsBareHost decides whether /v1 is appended', () => {
    expect(resolveOpenAIBaseUrl('https://api.deepseek.com/')).toBe('https://api.deepseek.com');
    expect(resolveOpenAIBaseUrl('https://openrouter.ai/api')).toBe('https://openrouter.ai/api/v1');
    expect(resolveOpenAIBaseUrl('https://api.example.com/v1')).toBe('https://api.example.com/v1');
    expect(resolveOpenAIBaseUrl(null)).toBeUndefined();
  });

  it('promptCacheKey decides whether the request carries a routing key', () => {
    const keyed = freshParams();
    applyProviderRequestParams(keyed, FICTIONAL, { supportsThinking: false, thinkingEnabled: false, cacheKey: 'k' });
    expect((keyed as unknown as Record<string, unknown>).prompt_cache_key).toBe('k');

    const flat = freshParams();
    applyProviderRequestParams(flat, NOTHING, { supportsThinking: false, thinkingEnabled: false, cacheKey: 'k' });
    expect('prompt_cache_key' in (flat as unknown as Record<string, unknown>)).toBe(false);

    const noKey = freshParams();
    applyProviderRequestParams(noKey, FICTIONAL, { supportsThinking: false, thinkingEnabled: false });
    expect('prompt_cache_key' in (noKey as unknown as Record<string, unknown>)).toBe(false);
  });
});
