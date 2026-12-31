import { expect, it, vi } from 'vitest';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright', () => ({ chromium: { launch } }));
vi.mock('../net-guard.js', () => ({ assertPublicHttpTarget: async () => {}, NetGuardError: class extends Error {} }));
import { captureSiteScreenshot } from '../site-snapshot.js';

const browser = (page: object) => ({ isConnected: () => false, on: () => {}, close: async () => {},
  newContext: async () => ({ newPage: async () => page, close: async () => {} }) });
const picture = () => captureSiteScreenshot('https://example.com/');

it('says a browser that no longer opens a page stopped answering, and the next picture gets a new one', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const stuck = { ...browser({}), isConnected: () => true, newContext: () => new Promise(() => {}) };
  launch.mockResolvedValueOnce(stuck);
  const failed = expect(picture()).rejects.toThrow('The browser for pictures stopped answering.');
  await vi.advanceTimersByTimeAsync(15_001);
  await failed;
  vi.useRealTimers();
  launch.mockRejectedValueOnce(Error('a new start'));
  await expect(picture()).rejects.toThrow('a new start');
});

it('names a browser that does not start, and a site that is down, never a script', async () => {
  launch.mockRejectedValueOnce(Error('browserType.launch: Timeout 15000ms exceeded.'));
  await expect(picture()).rejects.toThrow('The browser for pictures did not start.');

  const goto = vi.fn(async () => { throw Error('page.goto: Timeout 15000ms exceeded.'); });
  launch.mockResolvedValueOnce(browser({ goto }));
  await expect(picture()).rejects.toThrow('The site did not answer in time.');

  goto.mockImplementation(async () => { throw Error('page.goto: net::ERR_CONNECTION_TIMED_OUT at https://example.com/'); });
  launch.mockResolvedValueOnce(browser({ goto }));
  await expect(picture()).rejects.toThrow('ERR_CONNECTION_TIMED_OUT');
});
