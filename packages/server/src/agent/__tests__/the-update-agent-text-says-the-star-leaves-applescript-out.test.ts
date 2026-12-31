// An agent handing out screen control reads that "*" leaves AppleScript out.
import { describe, it, expect } from 'vitest';
import { getAllToolDefinitions } from '../tools/definitions.js';

describe('the permissions update_agent takes', () => {
  it('say that "*" does not include AppleScript', () => {
    const tool = getAllToolDefinitions().find((t) => t.name === 'update_agent');
    const permissions = (tool?.input_schema.properties as Record<string, { description: string }>).permissions;
    expect(permissions.description).toContain('"*" does not include AppleScript');
  });
});
