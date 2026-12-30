// An agent's first act on this Mac's screen tells the dashboards once per request; looking tells them nothing.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { ScreenWorkEvent } from '@dojo/shared';
import { MAIN } from '../../agent/tools/__tests__/scratch-dojo.js';
import { macWindow } from '../../agent/tools/__tests__/mac-window.js';

const seen = vi.hoisted(() => [] as ScreenWorkEvent[]);
vi.mock('../../gateway/ws.js', async (orig) => ({ ...await orig<object>(), broadcast: (e: ScreenWorkEvent) => { if (e.type === 'screen:work') seen.push(e); } }));
const { home, text, mac } = await macWindow('mac-work');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { screenWork, endScreenWork } = await import('../work.js');
const { openAsk, openDelegationJoin } = await import('../../work/store.js');
const { setConfigValue } = await import('../../config/config-value.js');

beforeAll(() => {
  fs.writeFileSync(path.join(home, 'osascript'), '#!/bin/sh\ncat >/dev/null 2>&1 </dev/null\n', { mode: 0o700 });
  vi.stubEnv('PATH', `${home}:/usr/bin:/bin`);
  setConfigValue('screen_share_enabled', 'true');
});
afterEach(() => { vi.useRealTimers(); endTurnContext(MAIN); endScreenWork(); setConfigValue('screen_share_enabled', 'true'); seen.length = 0; });
const turn = (request: string) => { openTurnContext(MAIN).root = { kind: 'ask', id: request, sourceMessageId: request }; };
const press = () => mac('press', { key: 'cmd+c' });

it('one signal for all acts of a request, over its turns too, and the end a little after the last turn', async () => {
  turn('r1');
  await press(); await press();
  expect(seen).toEqual([{ type: 'screen:work', agentId: MAIN, runId: expect.stringContaining('r1'), active: true }]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  endTurnContext(MAIN);
  vi.advanceTimersByTime(3_000);
  vi.useRealTimers();
  turn('r1'); await press();
  expect(seen).toHaveLength(1);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  endTurnContext(MAIN);
  vi.advanceTimersByTime(5_000);
  expect(seen[1]).toEqual({ ...seen[0], active: false });
  expect(screenWork()).toBeUndefined();
});

it('another request is another run', async () => {
  turn('r1'); await press(); endTurnContext(MAIN);
  turn('r2'); await press();
  expect(seen.map((e) => e.runId.slice(-2))).toEqual(['r1', 'r2']);
});

const ask = (id: string) => openAsk({ agentId: MAIN, messageId: id, conversationId: null, requesterId: null, title: 'x', openedAt: Date.now() });
const handOn = (parentWorkId: string, threadId: string) => openDelegationJoin({ agentId: MAIN, parentWorkId, replyConversationId: null, ttlAt: null, threads: [{ threadId }] });
const pressOn = async (threadId: string) => { openTurnContext(MAIN).root = { kind: 'a2a', id: threadId, sourceMessageId: null }; await press(); endTurnContext(MAIN); endScreenWork(); };
const runs = () => seen.filter((e) => e.active).map((e) => e.runId);

it('a helper\'s piece of a request, its result, and what that helper hands on are the same run', async () => {
  ask('r1'); handOn('ask:r1', 't1'); handOn('piece:ask:r1:t1', 't2');
  turn('r1'); await press(); endTurnContext(MAIN); endScreenWork();
  await pressOn('t1'); await pressOn('t2');
  expect(runs()).toEqual(['r1', 'r1', 'r1']);
});

it('a helper\'s thread that goes on for a new request is that request\'s run', async () => {
  ask('r3'); handOn('ask:r3', 't3'); await pressOn('t3');
  ask('r4'); handOn('ask:r4', 't3'); await pressOn('t3');
  expect(runs()).toEqual(['r3', 'r4']);
});

it('work that serves no request is a new run each turn', async () => {
  for (const n of [7, 8]) { openTurnContext(MAIN).turnNumber = n; await press(); endTurnContext(MAIN); }
  expect(new Set(seen.map((e) => e.runId)).size).toBe(2);
});

it('a script that brings an app forward counts, one that only reads does not, and nothing does with sharing off', async () => {
  turn('r1');
  await text(MAIN, 'applescript_run', { script: 'tell application "Notes" to get name of every note' });
  await mac('state');
  await mac('apps');
  expect(seen).toEqual([]);
  setConfigValue('screen_share_enabled', 'false');
  await press();
  expect(seen).toEqual([]);
  setConfigValue('screen_share_enabled', 'true');
  await text(MAIN, 'applescript_run', { script: 'tell application "Notes" to activate' });
  expect(seen).toHaveLength(1);
});
