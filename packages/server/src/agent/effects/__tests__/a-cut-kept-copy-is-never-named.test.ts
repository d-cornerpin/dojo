// A kept copy that stops half way (a full disk) leaves nothing at the kept path, so no agent is told to restore it.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo } = await import('../../tools/__tests__/scratch-dojo.js');
const { home } = await scratchDojo('cut-kept-copy', { 'notes/long.md': 'the whole original text\n' });
const { keepBeforeChange, keptVersionLine, keptRoot } = await import('../kept-versions.js');

const day = (): string => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

describe('a cut kept copy is never named', () => {
  it('leaves no kept file after a copy cut half way, and keeps the whole file on the next try', () => {
    const file = path.join(home, 'notes', 'long.md');
    const copy = path.join(keptRoot(), day(), file);
    const spy = vi.spyOn(fs, 'copyFileSync').mockImplementation((src, dest) => {
      const bytes = fs.readFileSync(src);
      fs.writeFileSync(dest, bytes.subarray(0, bytes.length / 2));
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    });

    keepBeforeChange({ path: file, real: file });
    expect(fs.existsSync(copy)).toBe(false);
    expect(keptVersionLine(file)).toBe('');

    spy.mockRestore();
    keepBeforeChange({ path: file, real: file });
    expect(fs.readFileSync(copy, 'utf8')).toBe('the whole original text\n');
    expect(keptVersionLine(file)).toContain(copy);
  });
});
