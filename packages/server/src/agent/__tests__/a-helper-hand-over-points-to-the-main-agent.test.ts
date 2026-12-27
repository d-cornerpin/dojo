// A helper's hand_over answer sends the word to the main agent; only the main agent asks the owner itself.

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

// Only 'agent-main' is the main agent: a helper gets the helper wording and the address check.
vi.mock('../../config/platform.js', () => ({ isPrimaryAgent: (id: string) => id === 'agent-main' }));
// The test server lives on loopback, so the helper's check resolves it by hand.
vi.mock('../tools/call-checks.js',()=>({firstRefusal:async()=>({})}));
vi.mock('../net-guard.js', () => ({ assertPublicHttpTarget: async () => ({ address: '127.0.0.1' }) }));
vi.mock('../../router/selector.js', () => ({ selectModel: () => null }));
// Empty stubs so importing browser.ts stays light; the actions under test reach none of them.
vi.mock('../model.js', () => ({}));
vi.mock('../../services/vision-model.js', () => ({}));
vi.mock('../../db/connection.js', () => ({}));

import { chromium, type LaunchOptions } from 'playwright';
import { executeWebBrowse, closeSession } from './exercise-browser.js';
vi.mock('../../inspect/redact.js',()=>({redactText:(s:string)=>s}));

// Every launch's options, in order; kept for the headless override below.
const launches: LaunchOptions[] = [];
const realLaunch = chromium.launch.bind(chromium);
vi.spyOn(chromium, 'launch').mockImplementation((options) => {
  launches.push(options ?? {});
  // A test box may have no screen: every launch runs headless unless DOJO_HEADED_TESTS says otherwise.
  return realLaunch(process.env.DOJO_HEADED_TESTS ? options : { ...options, headless: true });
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

let server: Server;
let baseUrl = '';

beforeAll(async () => {
  server = cookieServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await closeSession('agent-helper');
  await closeSession('agent-main');
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('a helper hand_over points to the main agent', () => {
  it('the helper answer sends the sign-in word to the main agent, never to the owner', async () => {
    const nav = await executeWebBrowse('agent-helper', { action: 'navigate', url: baseUrl });
    expect(nav).toContain('Navigation observed');

    const out = await executeWebBrowse('agent-helper', { action: 'hand_over' });
    expect(out).toContain('main agent');
    expect(out).not.toContain('Tell the owner');
    expect(out).not.toContain('screen_broadcast');
  });

  it('the main agent answer still asks the owner itself', async () => {
    const nav = await executeWebBrowse('agent-main', { action: 'navigate', url: baseUrl });
    expect(nav).toContain('Navigation observed');

    const out = await executeWebBrowse('agent-main', { action: 'hand_over' });
    expect(out).toContain('Tell the owner');
  });
});
