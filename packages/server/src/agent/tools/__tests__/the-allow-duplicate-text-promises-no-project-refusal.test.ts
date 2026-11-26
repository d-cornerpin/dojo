// The allow_duplicate text names only refusals the engine makes: it promises no similar-project refusal.
import { describe, it, expect } from 'vitest';
import { getAllToolDefinitions } from '../definitions.js';

describe('the allow_duplicate text promises no project refusal', () => {
  it('names the real guards and says there is no similar-project check', () => {
    const d = getAllToolDefinitions().find((t) => t.name === 'work_open')!;
    const text = (d.input_schema.properties as Record<string, { description: string }>).allow_duplicate.description;
    expect(text).not.toContain('similarly-titled project');
    expect(text).not.toContain('60 minutes');
    expect(text).toContain('It has no check for a similar project.');
    expect(text).toContain('last 5 minutes');
  });
});
