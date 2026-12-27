// Every web_browse action restarts a 10-minute clock; with no action the session closes, and the next action opens a new browser.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright', () => ({ chromium: { launch } }));

const assertPublicHttpTarget = vi.hoisted(() => vi.fn());
vi.mock('../net-guard.js', () => ({ assertPublicHttpTarget }));

// Empty stubs so importing browser.ts stays light, navigate() reaches none of them.
vi.mock('../model.js', () => ({}));
vi.mock('../../services/vision-model.js', () => ({}));
vi.mock('../../db/connection.js', () => ({}));

import {executeWebBrowse} from './exercise-browser.js';
vi.mock('../../config/platform.js',()=>({isPrimaryAgent:()=>true}));
vi.mock('../../inspect/redact.js',()=>({redactText:(s:string)=>s}));
vi.mock('../browser/observe.js',async original=>({...await original<typeof import('../browser/observe.js')>(),settle:async()=>'ready'}));

// Fake data only: a browser whose context and page come up cleanly.
function workingBrowser() {
  return {
    version:()=> '123.0',isConnected: () => true,
    on: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
    newContext: vi.fn().mockResolvedValue({
      pages:()=>[],close:async()=>{},on:vi.fn(),once:vi.fn(),newPage: vi.fn().mockResolvedValue({
        evaluate:async()=> 'text/html',ariaSnapshotJSON:async()=>({role:'document',children:[]}),
        on:vi.fn(),setDefaultTimeout:vi.fn(),isClosed:()=>false,goto: vi.fn().mockResolvedValue(undefined),
        title: vi.fn().mockResolvedValue('Example Domain'),
        url: () => 'https://example.com/',
      }),
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  launch.mockReset();
  assertPublicHttpTarget.mockReset();
  assertPublicHttpTarget.mockResolvedValue({ href: 'https://example.com/', address: '93.184.216.34' });
});

afterEach(() => {
  vi.useRealTimers();
});

it('keeps an owner request alive for an hour',async()=>{
  const b=workingBrowser();launch.mockResolvedValue(b);
  await executeWebBrowse('agent-hold',{action:'navigate',url:'https://example.com'});
  expect(await executeWebBrowse('agent-hold',{action:'hand_over'})).toContain('paused');
  await vi.advanceTimersByTimeAsync(60*60_000);
  expect(b.close).not.toHaveBeenCalled();
  await (await import('../browser/live.js')).closeLive('agent-hold');
  expect(b.close).toHaveBeenCalledTimes(1);
});
describe('the hidden browser closes after ten idle minutes', () => {
  it('ten idle minutes close the browser', async () => {
    const b = workingBrowser();
    launch.mockResolvedValue(b);

    await executeWebBrowse('agent-idle-1', { action: 'navigate', url: 'https://example.com/' });

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000 + 10);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('an action restarts the clock', async () => {
    const b = workingBrowser();
    launch.mockResolvedValue(b);

    await executeWebBrowse('agent-idle-2', { action: 'navigate', url: 'https://example.com/' });
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await executeWebBrowse('agent-idle-2', { action: 'navigate', url: 'https://example.com/' });

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000 + 10);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('close leaves no clock behind', async () => {
    const b = workingBrowser();
    launch.mockResolvedValue(b);

    await executeWebBrowse('agent-idle-3', { action: 'navigate', url: 'https://example.com/' });
    const closed = await executeWebBrowse('agent-idle-3', { action: 'close' });
    expect(closed).toBe('Browser closed.');
    expect(b.close).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(b.close).toHaveBeenCalledTimes(1);
  });
});
