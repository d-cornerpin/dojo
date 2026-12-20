// An address is OpenRouter only when its host is openrouter.ai: a proxy that spells the name in its path is not.
import { describe, it, expect } from 'vitest';
import { contractForModel } from '../model-contract.js';
import { providerModelsUrl } from '../../services/pricing-sync.js';

describe('an address is OpenRouter only on its own host', () => {
  it('openrouter.ai gets the OpenRouter contract and the modalities query', () => {
    const url = 'https://openrouter.ai/api/v1';
    expect(contractForModel({ providerBaseUrl: url, apiModelId: 'some/model' }).id).toBe('openrouter-proxy');
    expect(providerModelsUrl(url)).toContain('output_modalities=');
  });

  it('a proxy that only spells openrouter.ai in its path gets neither', () => {
    const url = 'https://proxy.example.com/openrouter.ai/v1';
    expect(contractForModel({ providerBaseUrl: url, apiModelId: 'some/model' }).id).not.toBe('openrouter-proxy');
    expect(providerModelsUrl(url)).not.toContain('output_modalities=');
  });
});
