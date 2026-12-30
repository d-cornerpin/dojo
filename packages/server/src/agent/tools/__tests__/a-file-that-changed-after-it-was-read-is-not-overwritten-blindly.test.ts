// Overwriting a file that moved after the agent read it: a helper is refused and told to read again,
// the main agent writes as asked and is told. Through the file tools; the test moves files under the agent.

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN, HELPER } = await import('./scratch-dojo.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const { NOTHING_RAN } = await import('../../engine-lines.js');

const { home, run } = await scratchDojo('changed-since-read', {
  'notes/helper-one.md': 'starting text\n',
  'notes/main-copy.md': 'starting text\n',
  'notes/unseen.md': 'starting text\n',
  'notes/helper-two.md': 'starting text\n',
});

const TEST_TEXT = 'the test wrote this\n';
const HELPER_TEXT = 'the helper wrote this\n';

/** Rewrite the file and push its time a minute ahead, so the move surely registers. */
function moveUnderAgent(p: string, body: string): Date {
  fs.writeFileSync(p, body);
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(p, later, later);
  return later;
}

const hhmm = (d: Date): string =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

describe('a file that changed after it was read is not overwritten blindly', () => {
  it('a helper is refused, the file keeps the new text', async () => {
    const p = path.join(home, 'notes', 'helper-one.md');
    expect(toolResultOf(await run(HELPER, 'file_read', { path: p })).isError).toBe(false);
    const later = moveUnderAgent(p, TEST_TEXT);
    const result = await run(HELPER, 'file_write', { path: p, content: HELPER_TEXT });
    const answer = toolResultOf(result).content;
    expect(toolResultOf(result).isError).toBe(true);
    expect(result.kind).toBe('refused');
    expect(answer.startsWith(NOTHING_RAN)).toBe(true);
    expect(answer).toContain(`changed at ${hhmm(later)}`);
    expect(fs.readFileSync(p, 'utf8')).toBe(TEST_TEXT);
  });

  it('after a second file_read the same file_write goes through', async () => {
    const p = path.join(home, 'notes', 'helper-one.md');
    expect(fs.readFileSync(p, 'utf8')).toBe(TEST_TEXT);   // the refused write above changed nothing
    expect(toolResultOf(await run(HELPER, 'file_read', { path: p })).isError).toBe(false);
    const result = await run(HELPER, 'file_write', { path: p, content: HELPER_TEXT });
    expect(toolResultOf(result).isError).toBe(false);
    expect(toolResultOf(result).content.startsWith(NOTHING_RAN)).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe(HELPER_TEXT);
  });

  it('the main agent writes and is told the file had changed, then where the version is kept', async () => {
    const p = path.join(home, 'notes', 'main-copy.md');
    expect(toolResultOf(await run(MAIN, 'file_read', { path: p })).isError).toBe(false);
    moveUnderAgent(p, 'someone else wrote this\n');
    const result = await run(MAIN, 'file_write', { path: p, content: 'the main agent wrote this\n' });
    const answer = toolResultOf(result).content;
    expect(toolResultOf(result).isError).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe('the main agent wrote this\n');
    const noteAt = answer.indexOf('This file had changed at');
    expect(noteAt).toBeGreaterThan(-1);
    expect(answer.indexOf('is kept at')).toBeGreaterThan(noteAt);
  });

  it('a file_write to a file the helper never read goes through', async () => {
    const p = path.join(home, 'notes', 'unseen.md');
    moveUnderAgent(p, 'the test wrote this a minute ago\n');
    const result = await run(HELPER, 'file_write', { path: p, content: HELPER_TEXT });
    expect(toolResultOf(result).isError).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe(HELPER_TEXT);
  });

  it('two file_writes by the same helper in a row are both written', async () => {
    const p = path.join(home, 'notes', 'helper-two.md');
    const first = await run(HELPER, 'file_write', { path: p, content: 'first write\n' });
    expect(toolResultOf(first).isError).toBe(false);
    const second = await run(HELPER, 'file_write', { path: p, content: HELPER_TEXT });
    expect(toolResultOf(second).isError).toBe(false);
    expect(fs.readFileSync(p, 'utf8')).toBe(HELPER_TEXT);
  });
});
