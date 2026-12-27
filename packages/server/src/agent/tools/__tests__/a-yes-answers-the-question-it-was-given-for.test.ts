import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

const { act, open, page, ref } = await browserPages({
  '/': '<button onclick="alert(\'Reading first\');document.title=confirm(\'Delete?\');alert(\'Draft deleted.\')">Delete</button>' +
    '<button onclick="setTimeout(()=>{document.title=confirm(\'Late?\')},1500)">Later</button><button onclick="document.title=confirm(\'Other?\')">Other</button>',
});

it('spends the yes on the question, not on a message box, and never asks to repeat after one', async () => {
  const done = await act({ action: 'click', ref: ref(await open('/'), 'Delete'), accept: true });
  expect(await page().title()).toBe('true');
  expect(done).toMatch(/Draft deleted\.\n.*\n Closed\./);
  expect(done).not.toContain('repeat click');
});

it('keeps the yes for a question that comes late, until the agent does something else', async () => {
  const later = await act({ action: 'click', ref: ref(await open('/'), 'Later'), accept: true });
  await act({ action: 'state' });
  await expect.poll(() => page().title(), { timeout: 4000 }).toBe('true');
  await act({ action: 'click', ref: ref(await act({ action: 'state' }), 'Later'), accept: true });
  await act({ action: 'click', ref: ref(await act({ action: 'state' }), 'Other') });
  expect(await page().title()).toBe('false');
  expect(later).toContain('Clicked');
});
