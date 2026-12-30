import { expect, it } from 'vitest';
import { macWindow } from './mac-window.js';
const { mac, mode, ref, find, acts, asks, turn } = await macWindow('mac-person');

it('stands back once in one plain line, and the same call goes on', async () => {
  turn();
  const call = { ref: await find('City'), text: 'Rome' };
  mode('person');
  expect(await mac('type', call)).toMatch(/^Error: A person is using the Mac[^\n]*You can go on at once[^\n]*$/);
  expect(acts()).toEqual([]);
  expect(await mac('type', call)).toContain('read back');
  expect(await mac('check', { ref: await find('Rush order'), checked: true })).toContain('read back');
});
it('a form stops with its fields named, and its new IDs go on', async () => {
  turn();
  const view = await mac('state');
  mode('person');
  const out = await mac('fill', { fields: [{ ref: ref(view, 'Hotel'), text: 'Inn' }, { ref: ref(view, 'Gate'), text: 'B2' }] });
  expect(out).toMatch(/0 of 2[\s\S]*Hotel": not set[\s\S]*Gate": not reached/);
  expect(await mac('type', { ref: ref(out, 'Hotel'), text: 'Inn' })).toContain('read back');
});
it('keys stand back the same way, and say when part of a text is there already', async () => {
  turn();
  mode('person');
  expect(await mac('type', { text: 'Rome' })).toMatch(/^Error: A person[^\n]*stopped part way\. Look at what is there[^\n]*You can go on at once/);
  expect(await mac('press', { key: 'tab' })).toContain('Pressed tab.');
  turn();
  expect(await mac('press', { key: 'tab' })).toMatch(/^Error: A person[^\n]*was not done/);
});
it('tells the helper where each turn begins, and the next turn is told again', async () => {
  for (let i = 0; i < 2; i++) {
    turn();
    await mac('apps');
    await mac('state');
    await mac('state');
  }
  expect(asks().filter((q) => q.op === 'read').map((q) => q.begin)).toEqual([true, false, true, false]);
  mode('person');
  expect(await mac('type', { ref: await find('City'), text: 'Bern' })).toContain('A person is using the Mac');
});
it('a stand-back leaves no trace of the act in the next look', async () => {
  turn();
  const ask = { ref: await find('City'), text: 'Oslo' };
  mode('person');
  await mac('type', ask);
  expect(await mac('state')).not.toContain('Last act');
});
