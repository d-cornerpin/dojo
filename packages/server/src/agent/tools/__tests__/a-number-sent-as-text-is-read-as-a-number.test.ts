// A number or a yes/no that a model writes as text is read as the number or the yes/no the tool expects, at the
// tool door, before any check runs. Text that is no number is still refused with the boundary's own words.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const { home, text } = await scratchDojo('number-as-text', { 'notes/lines.txt': 'alpha\nbravo\ncharlie', 'notes/patch.txt': 'old words\n' });
const lines = path.join(home, 'notes', 'lines.txt');
const patch = path.join(home, 'notes', 'patch.txt');

describe('a number sent as text is read as a number', () => {
  it('a required number sent as text runs the tool', async () => {
    // No Microsoft account is connected, so the Word document is saved on this Mac and the result names its path.
    const made = await text(MAIN, 'office_create_word_document', {
      filename: 'Numbers.docx', content: [{ type: 'paragraph', text: 'First paragraph.' }, { type: 'paragraph', text: 'Second paragraph.' }],
    });
    const file = /created locally at (\S+\.docx)/.exec(made)?.[1] ?? '';
    expect(file).toContain('Numbers.docx');
    const out = await text(MAIN, 'office_delete_block_in_word_document', { path: file, start: '1' });
    expect(out).not.toMatch(/^Error/);
    expect(out).toContain('Deleted 1 block(s) starting at position 1');
    const outline = await text(MAIN, 'office_get_word_document_outline', { path: file });
    expect(outline).toContain('First paragraph.');
    expect(outline).not.toContain('Second paragraph.');
  });

  it('text that is no number is still refused with the same words', async () => {
    const out = await text(MAIN, 'office_delete_block_in_word_document', { path: path.join(home, 'Words.docx'), start: 'one' });
    expect(out).toBe('Error: `start` must be a number (got string).');
  });

  it('an optional number sent as text pages a file read', async () => {
    const out = await text(MAIN, 'file_read', { path: lines, offset: '1', limit: '1' });
    expect(out).toContain('2\tbravo');
    expect(out).not.toContain('1\talpha');
    expect(out).not.toContain('3\tcharlie');
  });

  it('a yes/no sent as text is read as the yes/no', async () => {
    const out = await text(MAIN, 'file_patch', { path: patch, patches: [{ search: 'old', replace: 'new' }], dry_run: 'true' });
    expect(out).toContain('[Dry run');
    expect(fs.readFileSync(patch, 'utf8')).toBe('old words\n');
  });
});
