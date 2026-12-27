// While the first page waits for the owner, another job gets a browser of its own: signed out, asking nothing, gone with the first.
import { afterEach, expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { MAIN } from './scratch-dojo.js';

vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
const { act, open } = await browserPages({ '/shop': '', '/news': '' });
const { closeLive, liveBrowser } = await import('../../browser/live.js');
const { configureAccount } = await import('../../browser/profiles.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { startTurn } = await import('../../v2/turn-record.js');
const turn = () => startTurn({ agentId: MAIN, kind: 'engine', subjectKind: 'engine_event', subjectId: null, rootKind: null, rootId: null, sourceMessageId: null, convKey: null });
const cookies = (key: string) => liveBrowser(key)!.active!.page.evaluate('document.cookie');
afterEach(() => endTurnContext(MAIN));

it('holds no saved account, leaves the open request alone, and closes with the main browser', async () => {
  configureAccount(MAIN, 'create', 'Personal');
  const ctx = openTurnContext(MAIN);
  ctx.turnNumber = turn();
  await open('/shop');
  await liveBrowser(MAIN)!.active!.page.evaluate('document.cookie="signed=in; path=/; max-age=999"');
  await act({ action: 'close' });
  await open('/shop');
  expect(await cookies(MAIN)).toBe('signed=in');
  await act({ action: 'hand_over', reason: 'Sign in' });

  ctx.turnNumber = turn();
  await open('/news');
  const second = liveBrowser('work:' + MAIN)!;
  expect(await cookies('work:' + MAIN)).toBe('');
  expect(await act({ action: 'hand_over', reason: 'Again' })).toContain('only one can wait');
  expect(second.control.paused).toBe(false);
  expect(liveBrowser(MAIN)!.request!.reason).toBe('Sign in');

  await closeLive(MAIN);
  expect(second.closed).toBe(true);
});
