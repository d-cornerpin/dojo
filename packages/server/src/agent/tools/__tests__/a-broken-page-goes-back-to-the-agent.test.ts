// A page the agent writes is checked through the same render the canvas uses before it opens: a script
// error or a blank page comes back as problems for the agent to fix; a working page, a missing image or
// a slow resource load comes back clean.

import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

vi.hoisted(() => {
  // The suite gives every worker a scratch HOME, and Playwright looks for its browsers there
  // first; point it back at the Chromium installed on this Mac.
  const realHome = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (realHome && !process.env.PLAYWRIGHT_BROWSERS_PATH) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = `${realHome()}/Library/Caches/ms-playwright`;
  }
});

const { getBrowser } = await import('../../site-snapshot.js');
const { broadcast } = await import('../../../gateway/ws.js');
const { scratchDojo, MAIN } = await import('./scratch-dojo.js');

// site-snapshot has no close helper of its own: shut the shared browser down here.
afterAll(async () => {
  await (await getBrowser()).close();
});

const { home, text } = await scratchDojo('broken-page-back', {});

const openedEvents = () => vi.mocked(broadcast).mock.calls.filter(([e]) => (e as { type?: string }).type === 'dock:open');

beforeEach(() => {
  vi.mocked(broadcast).mockClear();
});

describe('a written page is checked before it opens, and the problems go back to the agent', () => {
  it('file_write of a page whose script throws keeps it out of the canvas and names the error', async () => {
    const file = path.join(home, 'broken.html');
    const answer = await text(MAIN, 'file_write', { path: file, content: '<script>throw new Error(\'boom\')</script><p>hi</p>' });
    expect(answer).toContain('The page was written but not shown');
    expect(answer).toContain('boom');
    expect(answer).toMatch(/it opens by itself once it loads cleanly\.$/);
    expect(openedEvents()).toHaveLength(0);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('file_patch that breaks a page ends its answer with what to fix, after the kept-version line', async () => {
    const file = path.join(home, 'patched.html');
    await text(MAIN, 'file_write', { path: file, content: '<script>var a = 1;</script><p>hi</p>' });
    vi.mocked(broadcast).mockClear();
    const answer = await text(MAIN, 'file_patch', { path: file, patches: [{ search: 'var a = 1;', replace: 'throw new Error(\'boom\');' }] });
    expect(answer).toContain('is kept at');
    expect(answer).toMatch(/it opens by itself once it loads cleanly\.$/);
    expect(openedEvents()).toHaveLength(0);
  });

  it('a page that is only an empty body is reported as blank', async () => {
    const answer = await text(MAIN, 'file_write', { path: path.join(home, 'blank-page.html'), content: '<html><body></body></html>' });
    expect(answer).toContain('the page is blank');
  });

  it('a page that draws a chart on a canvas opens and says so', async () => {
    const html = '<canvas id="c" width="20" height="20"></canvas>'
      + '<script>document.getElementById("c").getContext("2d").fillRect(0, 0, 10, 10);</script>';
    const answer = await text(MAIN, 'file_write', { path: path.join(home, 'chart-page.html'), content: html });
    expect(openedEvents()).toHaveLength(1);
    expect(answer).toContain('This document is now open in the canvas');
  });

  it('a missing image does not hold the page back', async () => {
    const answer = await text(MAIN, 'file_write', { path: path.join(home, 'image-page.html'), content: '<p>text</p><img src="missing.png">' });
    expect(openedEvents()).toHaveLength(1);
    expect(answer).toContain('This document is now open in the canvas');
  });

  it('a markdown note opens with no page check', async () => {
    const answer = await text(MAIN, 'file_write', { path: path.join(home, 'notes.md'), content: '# notes\n' });
    expect(openedEvents()).toHaveLength(1);
    expect(answer).toContain('This document is now open in the canvas');
    expect(answer).not.toContain('was written but not shown');
  });

  it('the broken page, written again corrected, opens', async () => {
    const answer = await text(MAIN, 'file_write', { path: path.join(home, 'broken.html'), content: '<p>fixed</p>' });
    expect(openedEvents()).toHaveLength(1);
    expect(answer).toContain('This document is now open in the canvas');
  });
});


it.each(['setTimeout(() => { for (;;) {} }, 25)', 'for (;;) {}'])('keeps and diagnoses a stuck script %s', async script => {
  const file = path.join(home, 'stuck.html');
  const started = Date.now();
  const answer = await text(MAIN, 'file_write', { path: file, content: '<p>hello</p><script>' + script + '</script>' });
  expect(answer).toContain('the page did not respond, usually because a script never finishes');
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(openedEvents()).toHaveLength(0);
  expect(fs.readFileSync(file, 'utf8')).toContain(script);
}, 35_000);
