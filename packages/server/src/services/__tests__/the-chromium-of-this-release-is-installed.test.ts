// The browser tests also pass on an older Chromium, which the Dojo falls back to. A release is tested on its own:
// when this fails, run `npx playwright install chromium` on this Mac.
import { expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
import { chromium } from 'playwright';
import { chromiumReady } from '../chromium.js';

it('finds the Chromium that belongs to this Playwright, window and hidden', () => {
  expect(chromiumReady(), 'not complete on this Mac: ' + chromium.executablePath()).toBe(true);
});
