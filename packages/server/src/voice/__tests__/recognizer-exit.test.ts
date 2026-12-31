import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
it('takes its Whisper listener with it on exit, signal and uncaught exception', async () => {
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, ['--import', 'tsx', 'src/voice/__tests__/helpers/recognizer-shutdown.mjs'], { timeout: 29000 });
  expect(stdout.match(/PASS/g)).toHaveLength(3);
}, 32000);
