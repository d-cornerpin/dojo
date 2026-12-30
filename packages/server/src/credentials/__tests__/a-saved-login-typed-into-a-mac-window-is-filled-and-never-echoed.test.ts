// A saved password typed by its name into a Mac window: the app gets the value, and no answer shows it.
import { expect, it } from 'vitest';
import { MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';
import { macWindow } from '../../agent/tools/__tests__/mac-window.js';
const { mac, text, find, asks } = await macWindow('mac-login');

it.each([['type', (ref: string, word: string) => ({ ref, text: word })], ['fill', (ref: string, word: string) => ({ fields: [{ ref, text: word }] })]])('%s', async (action, args) => {
  const value = 'fake-word-for-' + action;
  await text(MAIN, 'credential_add', { service_name: action, description: 'a test login', credentials: { password: value } });
  const out = await mac(action, args(await find('Email'), `{{cred:${action}.password}}`));
  expect(asks().filter((q) => q.kind === 'type').map((q) => q.text)).toEqual([value]);
  expect(out).toMatch(/et and read back/);
  expect(out).not.toContain(value);
});
