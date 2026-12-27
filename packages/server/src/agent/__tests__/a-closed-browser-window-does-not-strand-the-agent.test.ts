// Closing the session's page (the owner's window, or a page that crashed) does not strand the agent.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.hoisted(() => {
  // The suite gives every worker a scratch HOME, and Playwright looks for its browsers there
  // first; point it back at the Chromium installed on this Mac.
  const realHome = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (realHome && !process.env.PLAYWRIGHT_BROWSERS_PATH) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = `${realHome()}/Library/Caches/ms-playwright`;
  }
});

vi.mock('../../config/platform.js', () => ({ isPrimaryAgent: () => true }));
vi.mock('../../router/selector.js', () => ({ selectModel: () => null }));
// Empty stubs so importing browser.ts stays light; the actions under test reach none of them.
vi.mock('../model.js', () => ({}));
vi.mock('../../services/vision-model.js', () => ({}));
vi.mock('../../db/connection.js', () => ({}));

import { chromium, type LaunchOptions } from 'playwright';
import { executeWebBrowse, closeSession } from './exercise-browser.js';
vi.mock('../../inspect/redact.js',()=>({redactText:(s:string)=>s}));

// Every launch's options, in order, and every page the session opened, in order.
const launches: LaunchOptions[] = [];
const pages: import('playwright').Page[] = [];
const realLaunch = chromium.launch.bind(chromium);
vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
  launches.push(options ?? {});
  // A test box may have no screen: every launch runs headless unless DOJO_HEADED_TESTS says otherwise.
  const browser = await realLaunch(process.env.DOJO_HEADED_TESTS ? options : { ...options, headless: true });
  const realNewContext = browser.newContext.bind(browser);
  browser.newContext = async (ctxOptions) => {
    const context = await realNewContext(ctxOptions);
    const realNewPage = context.newPage.bind(context);
    context.newPage = async (...args: Parameters<typeof realNewPage>) => {
      const page = await realNewPage(...args);
      pages.push(page);
      return page;
    };
    return context;
  };
  return browser;
});

// A page that hands out a sign-in cookie on the first visit and reads it back on every visit after.
function cookieServer(): Server {
  return createServer((req, res) => {
    const signedIn = (req.headers.cookie ?? '').includes('session=signed-in');
    res.setHeader('Content-Type', 'text/plain');
    if (!signedIn) res.setHeader('Set-Cookie', 'session=signed-in');
    res.end(signedIn ? 'cookie: signed-in' : 'no cookie');
  });
}

// The platform mock above makes every agent the main one: no address check, no rate limit.
const AGENT = 'agent-owner';
let server: Server;
let baseUrl = '';

beforeAll(async () => {
  server = cookieServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await closeSession(AGENT);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('a closed browser window does not strand the agent', () => {
  it('a page the session opened closes, the next navigate opens a fresh browser', async () => {
    const nav = await executeWebBrowse(AGENT, { action: 'navigate', url: baseUrl });
    expect(nav).toContain('Navigation observed');
    const first = pages[pages.length - 1]!;
    await first.close();

    const again = await executeWebBrowse(AGENT, { action: 'navigate', url: baseUrl });
    expect(again.startsWith('Error')).toBe(false);
    await expect.poll(()=>first.context().browser()?.isConnected(),{timeout:4000}).toBe(false);
  });

  it('the owner closes the handed-over window, the next navigate opens a hidden browser', async () => {
    await executeWebBrowse(AGENT, { action: 'navigate', url: baseUrl });
    const handOver = await executeWebBrowse(AGENT, { action: 'hand_over',mode:'mac' });
    expect(handOver).toContain('Mac window');
    const window_ = pages[pages.length - 1]!;
    await window_.close();

    const again = await executeWebBrowse(AGENT, { action: 'navigate', url: baseUrl });
    expect(again.startsWith('Error')).toBe(false);
    await expect.poll(()=>window_.context().browser()?.isConnected(),{timeout:4000}).toBe(false);
    expect(launches[launches.length - 1]?.headless).toBe(true);
  });
});
