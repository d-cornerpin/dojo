// The relay has signed in to the Mac, or the Mac refused it: the real viewer and the real noVNC show the desktop with nothing typed, or say what to do.
import { expect, it } from 'vitest';
import { open, SIGNED_IN } from './helpers/stand-in-mac';

it('shows the Mac with nothing to type and no line about a login screen', async () => {
  const tab = await open({}, SIGNED_IN);
  expect(await tab.locator('input[type=password]').count()).toBe(0);
  expect(await tab.getByText('login screen').count()).toBe(0);
  await tab.close();
});

it('says in the relay\'s words that the Mac refused the saved sign-in, with a way on', async () => {
  const words = 'The Mac refused the saved sign-in.';
  const tab = await open({}, [[0, 0, 0, 0, words.length, ...Buffer.from(words)]], words);
  await tab.getByRole('button', { name: 'Reconnect' }).waitFor();
  await tab.close();
});
