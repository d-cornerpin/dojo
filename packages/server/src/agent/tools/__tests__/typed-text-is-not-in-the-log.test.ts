// What an agent types into a page is in the page and not in the server's log, which shows how long each text was.
import { beforeEach, expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { MAIN } from './scratch-dojo.js';

const logged = vi.hoisted((): string[] => []);
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../logger.js', async (orig) => {
  const keep = (...line: unknown[]) => { logged.push(JSON.stringify(line)); };
  return { ...(await orig<object>()), createLogger: () => ({ debug: keep, info: keep, warn: keep, error: keep }) };
});
const { act, open, page, ref } = await browserPages({ '/': '<label>City <input id=a></label><label>Password <input id=b type=password></label>' });
const log = () => logged.join('\n');
const held = () => Promise.all(['a', 'b'].map((id) => page().locator('#' + id).inputValue()));
beforeEach(() => { logged.length = 0; });

it('one text at a time', async () => {
  const v = await open('/');
  await act({ action: 'type', ref: ref(v, '"Password"'), text: 'zq9-secret-one' });
  await act({ action: 'type', name: 'City', text: 'Portland' });
  expect(await held()).toEqual(['Portland', 'zq9-secret-one']);
  expect(log()).toContain('<text, 14 characters>');
  expect(log()).toContain('<text, 8 characters>');
  expect(log()).not.toMatch(/zq9|Portland/);
}, 20000);

it('a whole form, its list sent as a list or as text', async () => {
  const fields = [{ name: 'City', text: 'Portland' }, { name: 'Password', text: 'zq9-secret-one' }];
  for (const sent of [fields, JSON.stringify(fields)]) {
    await open('/');
    await act({ action: 'fill', fields: sent });
    expect(await held()).toEqual(['Portland', 'zq9-secret-one']);
  }
  expect(log()).toContain(JSON.stringify([{ name: 'City', text: '<text, 8 characters>' }, { name: 'Password', text: '<text, 14 characters>' }]));
  expect(log()).not.toMatch(/zq9|Portland/);
}, 30000);

it('a saved login by its name', async () => {
  const { executeTool } = await import('../index.js');
  await executeTool(MAIN, { id: 'c', name: 'credential_add', arguments: { service_name: 'shop', description: 'a test login', credentials: { password: 'zq9-saved-word', site: '127.0.0.1' } } });
  await open('/');
  await act({ action: 'type', name: 'Password', text: '{{cred:shop.password}}' });
  await act({ action: 'fill', fields: [{ name: 'City', text: '{{cred:shop.password}}' }] });
  expect(await held()).toEqual(['zq9-saved-word', 'zq9-saved-word']);
  expect(log()).not.toContain('zq9');
}, 20000);

it('a call the tool turns back: unreadable arguments, or the text under a wrong name', async () => {
  await open('/');
  expect(await act({ __malformed_args: '{"action":"type","text":"zq9-secret-one' })).toContain('malformed JSON');
  await act({ action: 'type', name: 'Password', value: 'zq9-secret-one' });
  await act({ action: 'fill', fields: [{ name: 'Password', value: 'zq9-secret-one' }] });
  expect(log()).toContain('<text, 14 characters>');
  expect(log()).not.toContain('zq9');
}, 20000);
