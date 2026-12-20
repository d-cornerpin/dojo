// A model loses its tools only when its server says it takes no tools; a refused parameter, schema word or value is not that.
import { describe, it, expect } from 'vitest';
import { classifyRecoverableProviderError } from '../classifiers/provider.js';

const kind = (text: string) => classifyRecoverableProviderError(text)?.kind;

describe('what counts as a refusal of tools as a whole', () => {
  it.each([
    "400 Unsupported parameter: 'parallel_tool_calls' is not supported with this model.",
    "400 Invalid schema for function 'file_read': 'format' is unsupported in tools[3].function.parameters",
    "400 Unsupported value: 'temperature' does not support 0.2 with this model. (tool run 7)",
  ])('a refused parameter, schema or value is not a tools refusal: %s', (text) => {
    expect(kind(text)).not.toBe('tools_unsupported');
  });

  it.each([
    'Ollama call failed: HTTP 400 {"error":"registry.example.com/library/small-model does not support tools"}',
    '400 This model does not support Function Calling',
    '404 No endpoints found that support tool use',
  ])('a server that takes no tools is a tools refusal: %s', (text) => {
    expect(kind(text)).toBe('tools_unsupported');
  });

  it('a refused picture is still a picture refusal', () => {
    expect(kind('400 this model does not support image input')).toBe('vision_mismatch');
  });
});
