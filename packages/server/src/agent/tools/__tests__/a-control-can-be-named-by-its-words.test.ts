// On a page, an act can name a control by its exact words instead of its ref. The number wins while it still stands
// for a control, and words that fit two controls write nothing. A real headless page, through the tool.
import { expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const pages: Record<string, string> = {};
const { act, open, page, ref } = await browserPages(pages);
const show = (body: string) => { pages['/'] = body; return open('/'); };
const value = (id: string) => page().evaluate(`document.getElementById('${id}').value`);

it('clicks and fills a control the agent was never shown', async () => {
  await show('');
  await page().evaluate("document.body.innerHTML='<label>City: <input id=c></label><label>News <input type=checkbox id=n></label><button onclick=\"document.title=1\">Save</button>'");
  expect(await act({ action: 'type', name: 'city', text: 'Rome' })).toContain('verified');
  expect(await act({ action: 'fill', fields: [{ name: 'News', checked: true }, { name: 'City:', text: 'Oslo' }] })).toContain('2 of 2');
  expect(await act({ action: 'click', name: 'Save' })).toContain('Clicked.');
  expect([await value('c'), await page().title()]).toEqual(['Oslo', '1']);
}, 30000);

it('uses the number while it stands for a control, else the words', async () => {
  const view = await show('<label>City <input id=c></label><label>Hotel <input id=h></label>');
  await act({ action: 'type', ref: ref(view, 'Hotel'), name: 'City', text: 'Astor' });
  expect(await act({ action: 'type', ref: 'r1', name: 'City', text: 'Rome' })).toContain('verified');
  expect([await value('c'), await value('h')]).toEqual(['Rome', 'Astor']);
  const twice = [{ ref: ref(await act({ action: 'state' }), 'City'), text: 'x' }, { name: 'City', text: 'y' }];
  expect(await act({ action: 'fill', fields: twice })).toContain('only once');
}, 30000);

it('takes the field, not the button, when both carry the words of a text', async () => {
  await show('<input id=q aria-label=Search><button>Search</button>');
  expect(await act({ action: 'type', name: 'Search', text: 'Rome' })).toContain('verified');
  expect(await value('q')).toBe('Rome');
}, 30000);

it('lists the two controls that carry the same words and writes nothing', async () => {
  await show('<label>Other <input id=o></label>' + ['Home', 'Work'].map((g) => `<fieldset role=group aria-label=${g}><label>Box <input type=checkbox></label></fieldset>`).join(''));
  for (const call of [{ action: 'check', name: 'box', checked: true }, { action: 'click', name: 'Box' },
    { action: 'fill', fields: [{ name: 'Other', text: 'x' }, { name: 'Box', checked: true }] }]) {
    const said = await act(call);
    expect(said).toMatch(/2 controls are named[^\n]*Nothing was done/);
    expect(said).toMatch(/\[r\d+\] Home > checkbox "Box"[\s\S]*\[r\d+\] Work > checkbox "Box"/);
    expect(said).not.toContain('textbox "Other"');
  }
  expect([await page().locator('input:checked').count(), await value('o')]).toEqual([0, '']);
}, 30000);

it('says in one line that nothing is named so, and shows the list', async () => {
  await show('<button>Save</button>');
  const said = await act({ action: 'click', name: 'Send' });
  expect(said).toMatch(/^Error: No control here is named[^\n]*Send[^\n]*Nothing was done\.\n/);
  expect(said).toMatch(/\[r\d+\] [^\n]*button "Save"/);
}, 30000);
