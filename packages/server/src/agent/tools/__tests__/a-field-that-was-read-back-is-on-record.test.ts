// Setting a control and reading it back leaves a record of what was set where, never of what was put in it. A click, a key
// and a field the page changed leave none: nothing was seen to hold.
import { expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const pages: Record<string, string> = {};
const { act, open, ref } = await browserPages(pages);
const { getDb } = await import('../../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const show = (body: string) => { getDb().prepare('DELETE FROM tool_receipts').run(); pages['/'] = body; return open('/'); };
const rows = () => getDb().prepare('SELECT * FROM tool_receipts ORDER BY rowid').all() as { tool: string; verified: number; task_id: string | null; detail: string }[];
const sets = () => rows().map((r) => (JSON.parse(r.detail) as { set: string }).set);

it('records each single act that was read back, under the task the turn serves', async () => {
  openTurnContext(MAIN).servedWork = { taskId: 'trip', runId: null, taskKind: null, originConvKey: null };
  let v = await show('<label>City <input></label><label>Breakfast <input type=checkbox></label><label>Renewals <input type=checkbox checked></label><label>Room <select><option>Single</option><option>Double</option></select></label><button>Preview</button>');
  v = await act({ action: 'type', ref: ref(v, '"City"'), text: 'Portland' });
  v = await act({ action: 'check', ref: ref(v, '"Breakfast"'), checked: true });
  v = await act({ action: 'check', ref: ref(v, '"Renewals"'), checked: false });
  v = await act({ action: 'select', ref: ref(v, '"Room"'), option: 'Double' });
  v = await act({ action: 'click', ref: ref(v, 'Preview') });
  await act({ action: 'press', ref: ref(v, '"City"'), key: 'Tab' });
  endTurnContext(MAIN);
  expect(sets()).toEqual(['type: textbox "City"', 'check: checkbox "Breakfast"', 'uncheck: checkbox "Renewals"', 'select: combobox "Room"']);
  expect(rows().every((r) => r.tool === 'web_browse' && r.verified === 1 && r.task_id === 'trip')).toBe(true);
}, 30000);

it('records a filled form once, without the values, a password or a saved login', async () => {
  const { executeTool } = await import('../index.js');
  await executeTool(MAIN, { id: 'c', name: 'credential_add', arguments: { service_name: 'shop', description: 'a test login', credentials: { username: 'zq9-user-name', password: 'zq9-pass-word', site: '127.0.0.1' } } });
  const v = await show('<label>City <input></label><label>User <input></label><label>Password <input type=password></label><label>News <input type=checkbox checked></label>');
  const out = await act({ action: 'fill', fields: [{ ref: ref(v, '"City"'), text: 'Portland' }, { ref: ref(v, '"User"'), text: '{{cred:shop.username}}' },
    { ref: ref(v, '"Password"'), text: '{{cred:shop.password}}' }, { ref: ref(v, '"News"'), checked: false }] });
  expect(out).toContain('4 of 4');
  expect(sets()).toEqual(['fill 4 of 4: textbox "City", textbox "User", textbox "Password", checkbox "News" unchecked']);
  const kept = JSON.stringify([rows(), getDb().prepare('SELECT * FROM audit_log').all()]);
  expect(kept).not.toMatch(/Portland|zq9-|cred:/);
}, 30000);

it('says which field the page changed, and keeps what a stopped fill had set', async () => {
  const phone = `<label>Phone <input oninput="this.value='(555) 010-9999'"></label>`;
  let v = await show(phone + '<label>City <input></label>');
  await act({ action: 'fill', fields: [{ ref: ref(v, 'Phone'), text: '5550109999' }, { ref: ref(v, 'City'), text: 'Rome' }] });
  expect(JSON.parse(rows()[0].detail)).toEqual({ set: 'fill 1 of 2: textbox "City"', error: 'not as asked: textbox "Phone"' });
  v = await show(phone);
  expect(await act({ action: 'type', ref: ref(v, 'Phone'), text: '5550109999' })).toContain('reformatted');
  expect(sets()).toEqual([]);
  v = await show('<label>City <input oninput="d.style.display=\'block\'"></label><label>Hotel <input></label><div role=dialog id=d style="display:none">Which Rome?</div>');
  expect(await act({ action: 'fill', fields: [{ ref: ref(v, 'City'), text: 'Rome' }, { ref: ref(v, 'Hotel'), text: 'Astor' }] })).toContain('Stopped: A dialog opened');
  expect(sets()).toEqual(['fill 1 of 2: textbox "City"']);
}, 30000);
