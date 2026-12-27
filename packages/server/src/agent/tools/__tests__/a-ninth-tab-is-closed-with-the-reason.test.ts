import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

const { act, open, page } = await browserPages({ '/': '', '/more': '' });

it('keeps eight tabs and tells the agent why the ninth is gone', async () => {
  await open('/');
  await page().evaluate('for (let i = 0; i < 8; i++) open("/more")');
  await expect.poll(() => act({ action: 'state' }), { timeout: 8000 }).toContain('Tab limit (8)');
  expect(page().context().pages()).toHaveLength(8);
});
