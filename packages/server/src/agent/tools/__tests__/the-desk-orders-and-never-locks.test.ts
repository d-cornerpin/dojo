// The desk decides whose turn works on the Mac's screen. It orders the agents among themselves and never locks one out.
import { expect, it, vi } from 'vitest';
import { HELPER, MAIN, OPEN_SCOPE } from './scratch-dojo.js';
import { macWindow } from './mac-window.js';
vi.mock('../../surface/picture.js', async (orig) => ({ ...(await orig<object>()), screenRead: async () => 'a picture' }));
const { mac, by, mode, ref, acts, asks } = await macWindow('mac-desk', { ...OPEN_SCOPE, system_control: '*' });
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { notifyUserStop } = await import('../../stop-waiters.js');
const { noteArrivalWhileBusy } = await import('../../shared-state.js');
const { insertInboundMessageIfAbsent } = await import('../../../work/ask-title.js');
const { openAsk, openDelegationJoin } = await import('../../../work/store.js');
const helper = by(HELPER);
/** What a call reads once a turn before it waits for another agent's turn. */
const TOLD = /^Error: Another agent is working on this screen, and its work goes first\. This step was not done yet\. Do everything that needs no screen now\./;
/** A turn as the preflight opens it: `kind` is 'user' for a routine too. */
const turn = (who: string, kind: 'ask' | 'occurrence' | 'a2a', id = 'root-' + kind) =>
  Object.assign(openTurnContext(who), { kind: kind === 'a2a' ? 'a2a' : 'user', root: { kind, id, sourceMessageId: null } });
const settled = (p: Promise<unknown>) => Promise.race([p.then((out) => (String(out).startsWith('Error') ? out : 'done')), new Promise((r) => setTimeout(() => r('waits'), 500))]);

it('a turn that acted keeps the screen until it ends, also between its calls', async () => {
  turn(MAIN, 'ask');
  turn(HELPER, 'ask');
  await mac('press', { key: 'f8' });
  expect(await helper('press', { key: 'f9' })).toMatch(TOLD);
  const later = helper('press', { key: 'f9' });
  expect(await settled(later)).toBe('waits');
  await mac('press', { key: 'f7' });
  endTurnContext(MAIN);
  expect(await later).toContain('Pressed f9');
  expect(asks().filter((q) => q.op === 'input').map((q) => q.key)).toEqual(['f8', 'f7', 'f9']);
});
it.each([['a routine', 'occurrence'], ['work for another agent', 'a2a']] as const)('a person does not wait for the end of %s that holds the screen', async (_n, kind) => {
  turn(HELPER, kind);
  await helper('press', { key: 'f8' });
  turn(MAIN, 'ask');
  expect(await settled(mac('press', { key: 'f9' }))).toBe('done');
});
it('the main agent\'s routine does not wait for the end of a helper\'s background turn', async () => {
  turn(HELPER, 'a2a');
  await helper('press', { key: 'f8' });
  turn(MAIN, 'occurrence');
  expect(await settled(mac('press', { key: 'f9' }))).toBe('done');
});
it('a routine does not take the screen from a turn that serves a person: it reads why, may do other work, and its next call waits', async () => {
  turn(HELPER, 'ask');
  await helper('type', { ref: ref(await helper('state'), 'City'), text: 'Astoria' });
  turn(MAIN, 'occurrence');
  expect(await mac('state')).toMatch(TOLD);
  expect(await mac('display')).toBe('a picture');
  const routine = mac('press', { key: 'f9' });
  expect(await settled(routine)).toBe('waits');
  expect(await helper('state')).toContain('Astoria');
  endTurnContext(HELPER);
  expect(await routine).toContain('Pressed f9');
});
it('an agent that lost the screen is told once before it types blind, then goes on in the same turn', async () => {
  turn(MAIN, 'a2a');
  await mac('press', { key: 'f8' });
  turn(HELPER, 'ask');
  await helper('press', { key: 'f9' });
  endTurnContext(HELPER);
  expect(await mac('press', { key: 'f10' })).toMatch(/^Error: Another agent used the screen[^\n]*Use state, then go on\.$/);
  expect(await mac('press', { key: 'f10' })).toContain('Pressed f10');
});
it('a look moves nothing: it takes the screen from nobody, and a picture or the list of apps waits for nobody', async () => {
  turn(HELPER, 'a2a');
  await helper('press', { key: 'f8' });
  turn(MAIN, 'ask');
  expect(await mac('state')).toContain('City');
  expect(await helper('press', { key: 'f9' })).toContain('Pressed f9');
  endTurnContext(MAIN);
  turn(MAIN, 'occurrence');
  turn(HELPER, 'ask');
  await helper('press', { key: 'f8' });
  expect([await settled(mac('display')), await settled(mac('apps'))]).toEqual(['done', 'done']);
});
it('each agent has its own list: another\'s look costs one step, answered with a new list of the same app', async () => {
  turn(MAIN, 'ask');
  turn(HELPER, 'a2a');
  const mine = await mac('state', { app: 'Trips' });
  const theirs = await helper('state');
  expect(await helper('click', { ref: ref(mine, 'Review') })).toContain('STALE');   // an ID of another agent's list
  const out = await mac('click', { ref: ref(mine, 'Review') });
  expect(out).toMatch(/^Error: STALE/);
  expect(asks().filter((q) => q.op === 'read').at(-1)).toMatchObject({ app: 'Trips' });
  expect(acts()).toEqual([]);
  expect(await mac('click', { ref: ref(out, 'Review') })).toContain('Pressed');
  expect(theirs).toContain('City');
  expect(acts()).toEqual(['Review']);
});
it('two agents that each want one box on: it ends on, pressed once', async () => {
  turn(MAIN, 'ask');
  turn(HELPER, 'a2a');
  const tick = async (who: typeof mac, id: string) => {
    let out = await who('state');
    for (let i = 0; i < 3 && !/read back|Already/.test(out); i++) out = await who('check', { ref: ref(out, 'Rush order'), checked: true });
    endTurnContext(id);
    return out;
  };
  const [first, second] = await Promise.all([tick(mac, MAIN), tick(helper, HELPER)]);
  expect([first, second].every((o) => /read back|Already/.test(o))).toBe(true);
  expect(acts().filter((l) => l === 'Rush order')).toHaveLength(1);
});
it('a turn that ends in the middle of an act cuts the act and lets the screen go', async () => {
  turn(HELPER, 'ask');
  mode('wait');
  const cut = helper('click', { ref: ref(await helper('state'), 'Review') });
  await vi.waitFor(() => expect(acts()).toContain('Review'));
  turn(MAIN, 'occurrence');
  await mac('press', { key: 'f9' });
  const next = mac('press', { key: 'f9' });
  endTurnContext(HELPER);
  mode('ok');
  expect(await cut).toMatch(/^Error: Stopped\. The last act may have happened/);
  expect(await next).toContain('Pressed f9');
});
it('Stop ends a wait for the screen, and nothing of it is done later', async () => {
  turn(HELPER, 'ask');
  await helper('press', { key: 'f8' });
  turn(MAIN, 'occurrence');
  await mac('press', { key: 'f9' });
  const wait = mac('press', { key: 'f9' });
  expect(await settled(wait)).toBe('waits');
  notifyUserStop(MAIN);
  expect(await wait).toContain('This step was not done');
  endTurnContext(MAIN);
  endTurnContext(HELPER);
  turn(MAIN, 'ask');
  await mac('press', { key: 'f7' });
  expect(asks().filter((q) => q.op === 'input').map((q) => q.key)).toEqual(['f8', 'f7']);
});
it('the main agent\'s turn that brings a helper\'s result for a person\'s request takes the screen at once, and the other agent reads it', async () => {
  openAsk({ agentId: MAIN, messageId: 'r1', conversationId: null, requesterId: null, title: 'x', openedAt: Date.now() });
  openDelegationJoin({ agentId: MAIN, parentWorkId: 'ask:r1', replyConversationId: null, ttlAt: null, threads: [{ threadId: 't1' }] });
  turn(HELPER, 'ask');
  await helper('press', { key: 'f8' });
  turn(MAIN, 'a2a', 't1');
  expect(await settled(mac('press', { key: 'f9' }))).toBe('done');
  expect(await helper('press', { key: 'f8' })).toMatch(TOLD);
  const goesOn = helper('state');
  expect(await settled(goesOn)).toBe('waits');
  endTurnContext(MAIN);
  expect(await goesOn).toContain('City');
});
it('a routine that waits goes ahead the moment a person writes to its agent', async () => {
  turn(HELPER, 'ask');
  await helper('press', { key: 'f8' });
  turn(MAIN, 'occurrence');
  await mac('press', { key: 'f9' });
  const routine = mac('press', { key: 'f9' });
  expect(await settled(routine)).toBe('waits');
  insertInboundMessageIfAbsent({ id: 'he-writes', agentId: MAIN, role: 'user', content: 'Are you there?', senderName: null, channel: 'dashboard' } as never);
  noteArrivalWhileBusy(MAIN);
  expect(await settled(routine)).toBe('done');
});
