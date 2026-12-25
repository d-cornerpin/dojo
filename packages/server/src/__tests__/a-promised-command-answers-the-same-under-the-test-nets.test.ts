// The test nets wrap `exec` and `execFile`; their promised form must answer as the product sees it.
import { describe, it, expect } from 'vitest';
import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';

describe('a promised command under the test nets', () => {
  it('answers with both streams', async () => {
    expect(await promisify(exec)('echo kite')).toEqual({ stdout: 'kite\n', stderr: '' });
    expect(await promisify(execFile)('/bin/echo', ['kite'])).toEqual({ stdout: 'kite\n', stderr: '' });
  });

  it('is still refused by the nets', async () => {
    await expect(promisify(exec)('claude --version')).rejects.toThrow('TEST NET');
  });
});
