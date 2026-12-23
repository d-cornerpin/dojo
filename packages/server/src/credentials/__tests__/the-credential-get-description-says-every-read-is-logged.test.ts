import { describe, it, expect } from 'vitest';
import { credentialsToolDefinitions } from '../tools.js';

describe('the credential_get description tells the truth about a read', () => {
  it('says every read is audit-logged, and that the value never comes back', () => {
    const get = credentialsToolDefinitions.find((t) => t.name === 'credential_get');
    expect(get, 'the tool is offered').toBeDefined();

    expect(get?.description, 'a read is recorded').toContain('audit-logged');
    expect(get?.description, 'the value does not come back through the tool').toContain('never the value');
  });
});
