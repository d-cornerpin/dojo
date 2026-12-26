// When the canvas shows the file just edited and its copy could not be renewed, the agent is told so.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../../../microsoft/auth.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.auth);
vi.mock('../../../../microsoft/accounts.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.accounts);
vi.mock('../../../../microsoft/activity-log.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.activity);
vi.mock('../../../../microsoft/graph-fetch.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.graph);
vi.mock('../../../../microsoft/onedrive-chunk.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.chunk);
vi.mock('../../../../gateway/ws.js', async () => (await import('./helpers/fake-onedrive.js')).mocks.ws);

import { drive } from './helpers/fake-onedrive.js';
import { scratchDojo, MAIN } from '../../__tests__/scratch-dojo.js';

const { text } = await scratchDojo('onedrive-canvas');
const run = (name: string, args: Record<string, unknown>) => text(MAIN, name, args);

const write = (id: string, value: string) => run('office_write_spreadsheet_range', { file_id: id, sheet_name: 'S', range: 'A1', values: [[value]] });
const OLD = 'The change is made, but the canvas may still show this document as it was before.';

afterEach(() => { drive.looksLeft = Infinity; drive.downloadsLeft = Infinity; });

describe('an edit that leaves an old copy on the canvas', () => {
  it('says so when Excel cannot be asked about the file', async () => {
    drive.put('book', 'Budget.xlsx', 'old');
    await write('book', 'first');
    drive.looksLeft = 0;
    expect(await write('book', 'second')).toContain(OLD);
  });

  it('says so when the edited Word file cannot be read back', async () => {
    await run('office_create_word_document', { filename: 'Notes', content: [{ type: 'paragraph', text: 'One' }] });
    drive.downloadsLeft = 1;
    const out = await run('office_append_to_word_document', { file_id: 'new-2', content: [{ type: 'paragraph', text: 'Two' }] });
    expect(out).toContain(OLD);
  });
});
