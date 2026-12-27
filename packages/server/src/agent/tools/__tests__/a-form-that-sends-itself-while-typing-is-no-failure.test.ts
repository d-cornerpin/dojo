import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

const { act, open, ref } = await browserPages({
  '/': '<form action="/found"><label>Search<input name="q" oninput="this.form.submit()"></label></form>',
  '/found': (_req, res) => void setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<h1>Results</h1>'); }, 5000),
});

it('shows the page that the typing led to, on a slow site too', async () => {
  const view = await act({ action: 'type', ref: ref(await open('/'), 'Search'), text: 'lamp' });
  expect(view).toContain('The page changed. Check the result.');
  expect(view).toContain('Results');
}, 20000);
