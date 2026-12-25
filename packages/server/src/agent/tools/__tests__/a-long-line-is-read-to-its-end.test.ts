// A line too long for one row is cut, and the page names, after the file's text, the call that reads the rest of it.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { home, text } = await scratchDojo('long-line');
const { TOOL_RESULT_VIEW_CHARS } = await import('../../../memory/tool-result-view.js');

const MARK = / … \[line cut: \d+ chars in all\]/;
const READ_ON = /\[Line 2 is cut\. The rest of it: file_read\(path="[^"]+", offset=(\d+), column=(\d+)\)\]/;
const FENCE_END = 'END EXTERNAL';

describe('file_read inside a long line', () => {
  it('following each cut gives back the whole line, emoji and all, then the lines after it', async () => {
    // The 4,000th character falls inside a joined emoji, which must not be split over two pages.
    const long = 'a'.repeat(3997) + '👨\u200D👩\u200D👧' + 'b😀c'.repeat(40_000);
    const file = path.join(home, '.dojo', 'uploads', MAIN, 'export.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `first\n${long}\nlast`);

    // A received file is fenced as information only: the call to follow has to stand after the fence.
    const callIn = (page: string): RegExpExecArray | null => {
      expect(page).toContain(FENCE_END);
      const next = READ_ON.exec(page);
      if (next) expect(next.index).toBeGreaterThan(page.indexOf(FENCE_END));
      return next;
    };
    const rowOf = (page: string): string => /^ *2\t(.*)$/m.exec(page)![1]!.replace(MARK, '');

    let page = await text(MAIN, 'file_read', { path: file });
    expect(page).toContain('\tlast');
    let got = rowOf(page);
    expect(got).toBe('a'.repeat(3997));
    let next = callIn(page);
    let calls = 0;
    while (next) {
      page = await text(MAIN, 'file_read', { path: file, offset: Number(next[1]), column: Number(next[2]) });
      expect(page.length).toBeLessThanOrEqual(TOOL_RESULT_VIEW_CHARS);
      got += rowOf(page);
      next = callIn(page);
      // mid-line, no "continue at the next line" to skip the rest
      if (next) expect(page).not.toContain('[Read lines');
      expect(++calls).toBeLessThan(10);
    }
    expect(got).toBe(long);
    expect(page).toContain('3\tlast');
  });
});
