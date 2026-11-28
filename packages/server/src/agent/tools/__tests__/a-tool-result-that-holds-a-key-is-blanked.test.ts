// Every tool result leaves the executor with secrets blanked, not only a command's output: a plain file
// read that shows a key returns it blanked, and the rest of the file as written.

import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const FAKE_GITHUB = 'ghp_' + 'zq9FakeGithubToken000000000000042';
const dojo = await scratchDojo('result-blank', { 'notes/setup.txt': `step one is done\ntoken for the build: ${FAKE_GITHUB}\n` });

describe('a tool result that holds a key is blanked', () => {
  it('a file read shows the key blanked and the other lines as written', async () => {
    const out = await dojo.text(MAIN, 'file_read', { path: path.join(dojo.home, 'notes/setup.txt') });
    expect(out).toContain('step one is done');
    expect(out).toContain('<redacted-credential>');
    expect(out).not.toContain(FAKE_GITHUB);
  });
});
