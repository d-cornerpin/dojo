import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

const { act, open, ref } = await browserPages({
  '/': '<a target="_blank" href="/statement.pdf">View statement</a>',
  '/statement.pdf': (_req, res) => { res.writeHead(200, { 'Content-Type': 'application/pdf' }); res.end('%PDF-1.4\nfixture'); },
});

it('says that the new tab is a PDF and has the file ready', async () => {
  await act({ action: 'click', ref: ref(await open('/'), 'View statement') });
  await expect.poll(() => act({ action: 'tabs' })).toContain('t2');
  expect(await act({ action: 'switch_tab', tab: 't2' })).toContain('This is a PDF file. Download');
  await expect.poll(() => act({ action: 'downloads' })).toContain('ready');
});
