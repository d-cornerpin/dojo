// The agent hands its signed-in hidden-browser page to the owner as a window on the Mac, and carries on in it.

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
import { executeWebBrowse, closeSession } from '../browser.js';
import { getAllToolDefinitions } from '../tools/definitions.js';

// Every launch's options, in order: the hand-over is the second one and asks for a visible window.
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

describe('the hidden browser can be handed to the owner', () => {
  it('hand_over opens the page as a window on this Mac', async () => {
    const nav = await executeWebBrowse(AGENT, { action: 'navigate', url: baseUrl });
    expect(nav).toContain('Navigated to');

    const out = await executeWebBrowse(AGENT, { action: 'hand_over' });
    expect(out.startsWith('The page http://127.0.0.1:')).toBe(true);
    expect(launches[1]?.headless).toBe(false);
  });

  it('the next action continues in the carried-over signed-in page', async () => {
    const out = await executeWebBrowse(AGENT, { action: 'extract', goal: 'the page text' });
    expect(out).toContain('cookie: signed-in');
  });

  it('hand_over with no browser session asks for navigate first', async () => {
    const out = await executeWebBrowse('agent-no-browser', { action: 'hand_over' });
    expect(out).toBe('Error: No browser session. Use action "navigate" first.');
  });

  it('the web_browse definition lists hand_over in the action enum, before close', () => {
    const def = getAllToolDefinitions().find((d) => d.name === 'web_browse');
    const actions = (def!.input_schema.properties as Record<string, { enum?: string[] }>).action.enum!;
    expect(actions).toContain('hand_over');
    expect(actions.indexOf('hand_over')).toBeLessThan(actions.indexOf('close'));
  });
});
