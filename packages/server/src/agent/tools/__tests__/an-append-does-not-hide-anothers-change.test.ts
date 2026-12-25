// A helper adds to a file that moved after it read it: the append lands, and its next whole-file write is
// still refused, so the other change is not wiped unseen.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, HELPER } = await import('./scratch-dojo.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const effectFs = await import('../../effects/fs.js');

const { home, run } = await scratchDojo('append-after-change', { 'notes/list.md': 'starting text\n' });

describe('an append to a file another has changed', () => {
  it('adds the line and leaves the change unseen, so a whole write is refused', async () => {
    const p = path.join(home, 'notes', 'list.md');
    const anHourAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(p, anHourAgo, anHourAgo);
    await run(HELPER, 'file_read', { path: p });
    fs.writeFileSync(p, 'another wrote this\n');

    expect(toolResultOf(await run(HELPER, 'file_append', { path: p, content: 'my line\n' })).isError).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe('another wrote this\nmy line\n');
    const write = await run(HELPER, 'file_write', { path: p, content: 'mine only\n' });
    expect(toolResultOf(write).isError).toBe(true);
    expect(fs.readFileSync(p, 'utf8')).toBe('another wrote this\nmy line\n');
  });

  it('leaves a write that lands right after the append unseen too', async () => {
    const p = path.join(home, 'notes', 'list.md');
    await run(HELPER, 'file_read', { path: p });
    const stat = effectFs.promises.stat;
    const during = vi.spyOn(effectFs.promises, 'stat').mockImplementation(async (target) => {
      if (fs.readFileSync(p, 'utf8').endsWith('late line\n')) {
        fs.writeFileSync(p, 'another wrote late\n');
        const inAnHour = new Date(Date.now() + 3_600_000);
        fs.utimesSync(p, inAnHour, inAnHour);
      }
      return stat(target);
    });

    await run(HELPER, 'file_append', { path: p, content: 'late line\n' });
    during.mockRestore();
    expect(toolResultOf(await run(HELPER, 'file_write', { path: p, content: 'mine only\n' })).isError).toBe(true);
    expect(fs.readFileSync(p, 'utf8')).toBe('another wrote late\n');
  });
});
