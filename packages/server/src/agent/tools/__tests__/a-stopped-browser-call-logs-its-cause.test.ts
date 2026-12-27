import { afterAll, expect, it } from 'vitest';
import { scratchDojo, MAIN } from './scratch-dojo.js';
import { setLogBroadcast, type LogEntry } from '../../../logger.js';

await scratchDojo('browser-log');
const { closeLive, withBrowserCall } = await import('../../browser/live.js');
afterAll(() => closeLive(MAIN));

it('tells the agent in plain words and the log in the words of the error', async () => {
  const logged: LogEntry[] = [];
  setLogBroadcast((entry) => logged.push(entry));
  const result = await withBrowserCall(MAIN, 'call', () => Promise.reject(new Error('disk went away')));
  expect(result.content).toBe('Error: Browser call stopped. Inspect the page before continuing.');
  expect(JSON.stringify(logged)).toContain('disk went away');
});
