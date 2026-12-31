// What counts as taken back by the page: never what the agent or the owner changed. What did go back leaves the record,
// each time it was recorded.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const pages: Record<string, string> = {};
const { act, open, page, ref } = await browserPages(pages);
const { getDb } = await import('../../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { liveBrowser } = await import('../../browser/live.js');
const show = (body: string) => { pages['/'] = body; return open('/'); };
const errors = () => (getDb().prepare('SELECT detail FROM tool_receipts ORDER BY rowid').pluck().all() as string[]).map((d) => (JSON.parse(d) as { error?: string }).error);
const TOLD = 'the page took back what you set';
beforeEach(() => { openTurnContext(MAIN); getDb().prepare('DELETE FROM tool_receipts').run(); });
afterEach(() => endTurnContext(MAIN));

it('another choice of a radio group, or a box the agent sets back itself, is the agent\'s own doing', async () => {
  let v = await show('<label>Standard <input type=radio name=s></label><label>Express <input type=radio name=s></label><label>News <input type=checkbox></label>');
  for (const [name, checked] of [['Standard', true], ['Express', true], ['News', true], ['News', false]] as const) v = await act({ action: 'check', ref: ref(v, name), checked });
  expect(await act({ action: 'state' }) + v).not.toContain(TOLD);
  expect(errors()).toEqual([undefined, undefined, undefined, undefined]);
}, 30000);

it.each([['a number', '(503) 555-0118', '5035550118'], ['a name', 'ROME', 'Rome']])('%s the page writes its own way again, as it stood before, is not told', async (_what, before, text) => {
  const v = await show(`<label>Field <input id=c value="${before}"></label>`);
  await act({ action: 'type', ref: ref(v, 'Field'), text });
  await page().evaluate(`c.value=${JSON.stringify(before)}`);
  expect(await act({ action: 'state' })).not.toContain(TOLD);
  expect(errors()).toEqual([undefined]);
}, 30000);

it('what went back before an own click is told with that click, and what the click changes is not', async () => {
  let v = await show('<label>City <input id=c></label><label>Hotel <input id=h></label><button onclick="h.value=\'\'">Next</button>');
  v = await act({ action: 'fill', fields: [{ ref: ref(v, 'City'), text: 'Rome' }, { ref: ref(v, 'Hotel'), text: 'Astor' }] });
  await page().evaluate("c.value=''");
  v = await act({ action: 'click', ref: ref(v, 'Next') });
  expect(v.split(TOLD)).toHaveLength(2);
  expect(await act({ action: 'state' })).not.toContain(TOLD);
  expect(errors()).toEqual(['not as asked: textbox "City"']);
}, 30000);

it('an act that fails tells it too', async () => {
  const v = await show('<label>City <input id=c></label>');
  await act({ action: 'type', ref: ref(v, 'City'), text: 'Rome' });
  await page().evaluate("c.value=''");
  expect(await act({ action: 'click', ref: 'r1' })).toContain(TOLD);
}, 30000);

it('set twice, a value that goes back leaves both records', async () => {
  let v = await show('<label>City <input id=c></label>');
  for (let i = 0; i < 2; i++) v = await act({ action: 'type', ref: ref(v, 'City'), text: 'Rome' });
  await page().evaluate("c.value=''");
  const seen = await act({ action: 'state' });
  expect(seen.split(TOLD)).toHaveLength(2);
  expect(seen).toContain('textbox "City"');
  expect(errors()).toEqual(['not as asked: textbox "City"', 'not as asked: textbox "City"']);
}, 30000);

it('a field changed once the owner has had the page is not told', async () => {
  const v = await show('<label>City <input id=c></label>');
  await act({ action: 'type', ref: ref(v, 'City'), text: 'Rome' });
  const s = liveBrowser(MAIN)!;
  const id = await s.connect('owner', true);
  await page().evaluate("c.value=''");
  await s.release('owner', id!, true);
  expect(await act({ action: 'state' })).not.toContain(TOLD);
}, 30000);
