// A text read with a prompt or question is answered by the light model; when it cannot be, the raw text comes back with a note.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { lookup, selectModel, callModel } = vi.hoisted(() => ({
  lookup: vi.fn(),
  selectModel: vi.fn(),
  callModel: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({ default: { lookup }, lookup }));
vi.mock('../../permissions.js', () => ({ checkPermission: () => ({ allowed: true }) }));
vi.mock('../../../config/loader.js', () => ({ getSearchApiKey: () => null }));
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }),
}));
vi.mock('../../../router/selector.js', () => ({ selectModel }));
vi.mock('../../model.js', () => ({ callModel }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { webFetch } from '../../web-tools.js';
import fs from 'node:fs';
import path from 'node:path';
import { getAllToolDefinitions } from '../definitions.js';
import { stripOutsideMarks } from '../../../tools/external-content.js';

const URL_ = 'https://example.com/page';
const realFetch = globalThis.fetch;

beforeEach(() => {
  lookup.mockReset();
  lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  selectModel.mockReset();
  selectModel.mockReturnValue({ modelId: 'light-model' });
  callModel.mockReset();
  callModel.mockResolvedValue({ content: 'The answer is 42.' });
  globalThis.fetch = (() =>
    Promise.resolve(new Response('the raw page body', { status: 200, headers: { 'content-type': 'text/plain' } }))
  ) as typeof globalThis.fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const read = async (): Promise<string> => stripOutsideMarks(await webFetch('agent-one', { url: URL_, prompt: 'find the answer' }));

describe('a text can be asked a question', () => {
  it('gives the small model answer under the extracted header', async () => {
    const out = await read();
    expect(out).toContain(`Fetched from ${URL_} (extracted via prompt):`);
    expect(out).toContain('The answer is 42.');
  });

  it('says so and shows the raw page when no light model exists', async () => {
    selectModel.mockReturnValue(null);
    const out = await read();
    expect(out.startsWith('(NOTE: your prompt was not applied: no light-tier model was available.)')).toBe(true);
    expect(out).toContain('the raw page body');
  });

  it('names the 45-second bound when the small model times out', async () => {
    callModel.mockRejectedValue(new Error('The operation was aborted due to timeout'));
    const out = await read();
    expect(out).toContain('the small model was still working at its 45-second bound and was abandoned');
    expect(out).toContain('the raw page body');
  });
});

describe('the file and result tools offer a question', () => {
  it.each(['file_read', 'tool_result_read'])('%s ends with a string question property', (name) => {
    const props = Object.entries(getAllToolDefinitions().find((d) => d.name === name)?.input_schema.properties ?? {});
    const [key, spec] = props[props.length - 1] as [string, { type: string }];
    expect(key).toBe('question');
    expect(spec.type).toBe('string');
  });
});

const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { getDb } = await import('../../../db/connection.js');
const { home, text } = await scratchDojo('ask-file', {
  'notes.txt': 'line one\nline two\n',
  'long.txt': `${'x'.repeat(59_996)}\nend`,
});
fs.writeFileSync(path.join(home, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64'));

const asText = async (tool: string, args: Record<string, unknown>): Promise<string> => stripOutsideMarks(String(await text(MAIN, tool, args)));

describe('a file or a kept result can be asked a question', () => {
  it('file_read answers from a small model that read the file', async () => {
    const file = path.join(home, 'notes.txt');
    const out = await asText('file_read', { path: file, question: 'which line is second?' });
    expect(out.startsWith('Answer from a small model')).toBe(true);
    expect(out).toContain(`Answer from a small model that read ${file}:`);
    expect(out).toContain('The answer is 42.');
  });

  it('file_read of a long file says only the first 50000 characters were read', async () => {
    const out = await asText('file_read', { path: path.join(home, 'long.txt'), question: 'what ends it?' });
    expect(out).toContain(' from the first 50000 of 60000 characters; the rest was not read');
  });

  it('file_read with no light model shows the page behind a note', async () => {
    selectModel.mockReturnValue(null);
    const out = await asText('file_read', { path: path.join(home, 'notes.txt'), question: 'which line is second?' });
    expect(out).toContain('(NOTE: your question was not applied: no light-tier model was available.)');
    expect(out).toContain('line two');
  });

  it('file_read of an image ignores the question', async () => {
    const out = await asText('file_read', { path: path.join(home, 'dot.png'), question: 'what is it?' });
    expect(callModel).not.toHaveBeenCalled();
    expect(out).not.toContain('Answer from a small model');
  });

  it('tool_result_read gives the small model the whole kept result, past its first page', async () => {
    const db = getDb();
    db.prepare("INSERT INTO messages (id, agent_id, lane, role, content, sent_at, created_at) VALUES ('m-kept', ?, 'owner', 'tool', '[]', 1700000000000, 1700000000000)").run(MAIN);
    const whole = 'row padding padding padding\n'.repeat(8000);
    db.prepare("INSERT INTO kept_tool_results (message_id, tool_use_id, agent_id, tool_name, content) VALUES ('m-kept', 'call-kept', ?, 'exec', ?)").run(MAIN, whole);
    const out = await asText('tool_result_read', { id: 'call-kept', question: 'what is at the end?' });
    expect(out).toContain(`Answer from a small model that read tool result call-kept from the first 50000 of ${whole.length} characters`);
  });
});
