// Words an agent types into a page are no secrets: its reply to the owner and the page it reads next keep them.
import { expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { act, open, ref } = await browserPages({ '/': '<label>City <input></label><label>Room <select><option>Single</option><option>Double bed</option></select></label><h2>Trips to Portland</h2>' });

it('a typed city and a chosen room stay readable', async () => {
  const { noteDeclaredSecretsFromToolCalls, redactHandedCredentials } = await import('../../../credentials/secret-fields.js');
  const v = await open('/');
  const city = { action: 'type', ref: ref(v, '"City"'), text: 'Portland' };
  noteDeclaredSecretsFromToolCalls(MAIN, [{ name: 'web_browse', arguments: city }]);
  const after = await act(city);
  expect(after).toContain('Trips to Portland');
  const room = { action: 'select', ref: ref(after, '"Room"'), option: 'Double bed' };
  noteDeclaredSecretsFromToolCalls(MAIN, [{ name: 'web_browse', arguments: room }]);
  await act(room);
  const reply = 'Your trip to Portland is booked, with a Double bed.';
  expect(redactHandedCredentials(MAIN, reply)).toBe(reply);
}, 20000);
