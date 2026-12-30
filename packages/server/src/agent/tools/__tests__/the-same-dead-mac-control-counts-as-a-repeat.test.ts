// The repeat rule reads a Mac control by its words: a new look gives it a new ID, and it is still the same control.
import { expect, it } from 'vitest';
import { MAIN } from './scratch-dojo.js';
import { macWindow } from './mac-window.js';
const { mac, find } = await macWindow('mac-repeat');
const { countedArgs, pageLeft } = await import('../../mac/control.js');
const { fingerprint, identicalCallSignature } = await import('../../v2/repeat-rule.js');

const press = async (control: string, near = '') => {
  const args = { action: 'check', ref: await find(control, near), checked: true };
  const call = identicalCallSignature('mac_control', countedArgs(MAIN, args));
  return call + fingerprint(await mac('check', args) + pageLeft(MAIN), undefined, 'mac_control');
};
it('the same box without a result is one call, another box is another', async () => {
  await press('Live preview');
  const first = await press('Live preview');
  expect(await press('Live preview')).toBe(first);
  expect(await press('Notify me', 'Home')).not.toBe(await press('Notify me', 'Work'));
});
