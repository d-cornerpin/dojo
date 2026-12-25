// The file a helper has seen is the one that was read: a save made while the small model answers is noticed.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, HELPER } from './scratch-dojo.js';

const save = vi.hoisted(() => ({ during: (): void => {} }));
vi.mock('../../ask-text.js', () => ({
  askText: async () => { save.during(); return { answer: 'the old words', readNote: '' }; },
  skipNote: () => '',
}));

const dojo = await scratchDojo('save-during-question', { 'plan.txt': 'old\n' });

describe('a save while a question about the file is being answered', () => {
  it('is not overwritten by the helper afterwards', async () => {
    const file = path.join(dojo.home, 'plan.txt');
    fs.utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    save.during = () => fs.writeFileSync(file, 'newer\n');
    await dojo.text(HELPER, 'file_read', { path: file, question: 'what does it say?' });
    expect(await dojo.text(HELPER, 'file_write', { path: file, content: 'from the old words\n' })).toMatch(/changed at .* after you last read it/);
    expect(fs.readFileSync(file, 'utf8')).toBe('newer\n');
  });
});
