// The door says of a `mac_control` step whether it ran: one that was held before anything of it ran is refused, whoever held it.
import { expect, it } from 'vitest';
import { HELPER, MAIN, OPEN_SCOPE } from './scratch-dojo.js';
import { macWindow } from './mac-window.js';
const { mac, by, run, mode, turn, ref } = await macWindow('mac-held', { ...OPEN_SCOPE, system_control: '*' });
const { openTurnContext } = await import('../../turn-context.js');
const { notifyUserStop } = await import('../../stop-waiters.js');
const press = (who = MAIN, rest: object = { key: 'f9' }) => run(who, 'mac_control', { action: 'press', ...rest });
const form = async (state: string) => {
  turn();
  const view = await mac('state');
  mode(state);
  return run(MAIN, 'mac_control', { action: 'fill', fields: ['City', 'Hotel'].map((name) => ({ ref: ref(view, name), text: 'Rome' })) });
};
const asked = (who: string) => Object.assign(openTurnContext(who), { kind: 'user', root: { kind: 'ask', id: 'root-' + who, sourceMessageId: null } });

it.each([
  ['a key is missing', async () => press(MAIN, {})],
  ['macOS has not given the permission', async () => { mode('denied'); return press(); }],
  ['a person is at the Mac', async () => { turn(); mode('person'); return press(); }],
  ['a person is at the Mac before the first field of a form', () => form('person')],
  ['macOS took the permission back before a form', () => form('denied')],
  ['macOS took the permission back before a click', async () => {
    turn();
    const button = ref(await mac('state'), 'Review');
    mode('denied');
    return run(MAIN, 'mac_control', { action: 'click', ref: button });
  }],
  ['another agent has the screen', async () => { asked(MAIN); asked(HELPER); await mac('press', { key: 'f8' }); return press(HELPER); }],
  ['the owner pressed Stop while it waited', async () => {
    asked(MAIN); asked(HELPER);
    await mac('press', { key: 'f8' });
    await press(HELPER);
    const waits = press(HELPER);
    setTimeout(() => notifyUserStop(HELPER), 200);
    return waits;
  }],
  ['another agent used the screen since', async () => {
    Object.assign(turn(), { kind: 'a2a', root: { kind: 'a2a', id: 't', sourceMessageId: null } });
    await mac('press', { key: 'f8' });
    asked(HELPER);
    await by(HELPER)('press', { key: 'f8' });
    return press();
  }],
  ['the owner has the Mac in hand', async () => { turn(); await mac('hand_over', { reason: 'Sign in' }); const out = await press(HELPER); await mac('take_back'); return out; }],
])('refused: %s', async (_why, step) => {
  expect(await step()).toMatchObject({ kind: 'refused', reason: 'invalid_args' });
});

it.each([
  ['a person came in the middle of a text', 'person', { action: 'type', text: 'Rome' }],
  ['the app does not answer', 'frozen', { action: 'state' }],
  ['the control is from no list', 'ok', { action: 'click', ref: 'r1' }],
])('not refused: %s', async (_why, state, args) => {
  turn();
  mode(state);
  expect((await run(MAIN, 'mac_control', args)).kind).toBe('failed');
});

it('not refused: a person came after the first field of a form', async () => {
  expect((await form('joins')).kind).toBe('failed');
});
