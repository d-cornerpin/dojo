// A model without native tools reads them in its instructions, with each tool's real parameters: the allowed
// values and the nested parts, the same schema a model with tools is sent.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

const SCHEMA = vi.hoisted(() => ({
  type: 'object',
  properties: {
    mode: { type: 'string', enum: ['replace', 'append'] },
    rows: { type: 'array', maxItems: 5, items: { type: 'object', properties: { cell: { type: 'string' } }, required: ['cell'] } },
  },
  required: ['rows'],
}));

vi.mock('../tools/surface.js', () => ({ getFilteredTools: () => [{ name: 'file_read', description: 'Reads.', input_schema: SCHEMA }] }));
vi.mock('../../db/connection.js', async () => (await import('./fixtures/provider-wire.js')).connectionModule());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { useProviderWire, callOn, db, bodyOf } from './fixtures/provider-wire.js';

useProviderWire({ beforeAll, afterAll, beforeEach, afterEach });

describe.each(['ollama', 'compatible'] as const)('%s, told to write its calls', (form) => {
  it('is shown the allowed values and the nested parts', async () => {
    db.current!.prepare('UPDATE models SET capabilities = ? WHERE id = ?').run('["text"]', `m-${form}`);
    await callOn(form, false);
    const system = (bodyOf(0).messages as Array<{ content: string }>)[0].content;
    expect(system).toContain(`### file_read\nReads.\nParameters (JSON Schema): ${JSON.stringify(SCHEMA)}`);
  });
});
