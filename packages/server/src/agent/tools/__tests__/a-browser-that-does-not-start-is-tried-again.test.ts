// Chromium does not start once: the agent reads that the Dojo tries again by itself, and its next browse opens the page.
import { expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';

const { open } = await browserPages({ '/': '<p>Opening hours</p>' });
const { chromium } = await import('playwright');

it('says that the next browse tries again, and it does', async () => {
  const launch = chromium.launch.bind(chromium);
  vi.spyOn(chromium, 'launch').mockImplementationOnce(() => launch({ executablePath: '/no/such/chromium' }));
  const failed = await open('/');
  expect(failed).toContain('Cannot launch Chromium. The Dojo tries again at the next browse.');
  expect(failed).not.toContain('Check Setup');
  expect(await open('/')).toContain('Opening hours');
}, 40_000);
