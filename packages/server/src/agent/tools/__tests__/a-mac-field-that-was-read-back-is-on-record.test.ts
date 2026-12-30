// Controls set in a Mac window and read back are on record by their labels, never by what was put in them. A click, a
// hidden text and a text the app may not have are not on record as set.
import { beforeEach, expect, it } from 'vitest';
import { macWindow } from './mac-window.js';
const { mac, mode, find, ref } = await macWindow('mac-record');
const { getDb } = await import('../../../db/connection.js');
const records = () => (getDb().prepare("SELECT detail FROM tool_receipts WHERE tool = 'mac_control' ORDER BY rowid").all() as { detail: string }[]).map((r) => JSON.parse(r.detail) as object);
beforeEach(() => { getDb().prepare('DELETE FROM tool_receipts').run(); });
const fields = (view: string, ...names: string[]) => ({ fields: names.map((n) => ({ ref: ref(view, n), text: 'Elm' })) });

it('records a single act and a form', async () => {
  await mac('type', { ref: await find('Street'), text: 'Oak' });
  await mac('click', { ref: await find('Review') });
  await mac('fill', fields(await mac('state'), 'Street', 'Region'));
  expect(records()).toEqual([{ set: 'type: textbox "Street"' }, { set: 'fill 2 of 2: textbox "Street", textbox "Region"' }]);
});
it('does not record a hidden text, or a text the app may not have', async () => {
  await mac('type', { ref: await find('Password'), text: 'Elm' });
  mode('loose');
  await mac('type', { ref: await find('Street'), text: 'Oak' });
  await mac('fill', fields(await mac('state'), 'Street', 'Region'));
  expect(records()).toEqual([]);
});
