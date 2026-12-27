// The header's own markup and styles, laid out by a real browser from phones to wide desktops.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Button, Icon } from '../components/ui';
import { RoomHeader } from '../components/ui/RoomMenu';

vi.mock('../hooks/useShade', () => ({ useShade: () => ({ chosen: 'daylight', choose: vi.fn() }) }));
vi.mock('../components/ActivityProvider', () => ({ useActivity: () => ({ unread: 1 }) }));

const keys = {
  browser: <Button key="browser" kind="icon" className="browser-key"><Icon name="globe" /></Button>,
  canvas: <Button key="canvas" kind="icon" className="recall"><Icon name="canvas" /></Button>,
};
const shown: (keyof typeof keys)[][] = [[], ['browser'], ['canvas'], ['browser', 'canvas']];
const page = (which: (keyof typeof keys)[]) => render(
  <MemoryRouter>
    <div className="dojo3-stage"><div className="dojo3-stage__main room" data-compact="false" data-menu="closed">
      <div className="dojo3-orb-glass-wrap" />
      <RoomHeader visit={vi.fn()} expanded={false} toggle={vi.fn()} leave={vi.fn()} label="">{which.map(k => keys[k])}</RoomHeader>
    </div></div>
  </MemoryRouter>).container.innerHTML;

let browser: Browser;
let css: string;
beforeAll(async () => {
  const file = path.join(import.meta.dirname, '../index.css');
  css = (await postcss([tailwind({ content: [{ raw: 'flex' }] })]).process(fs.readFileSync(file, 'utf8'), { from: file })).css;
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

it.each([320, 360, 375, 390, 414, 430, 768, 769, 1024, 1440, 1920])('at %i px one, two or three buttons stand evenly beside the orb', async width => {
  const tab = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
  for (const which of shown) {
    await tab.setContent(`<style>${css}</style>${page(which)}`);
    const { orb, buttons } = await tab.evaluate(() => ({
      orb: document.querySelector('.dojo3-orb-glass-wrap')!.getBoundingClientRect().right,
      buttons: Array.from(document.querySelectorAll('.room-menu-key ~ .btn--round'), b => b.getBoundingClientRect().toJSON() as DOMRect),
    }));
    expect(buttons).toHaveLength(which.length + 1);
    expect(buttons[0].left).toBeGreaterThan(orb);
    expect(buttons.at(-1)!.right).toBeLessThanOrEqual(width);
    // One even step: on a phone neighbours touch without overlapping, on a wider screen 10 px lie between them.
    for (const [i, b] of buttons.entries()) {
      expect(b.height).toBeGreaterThanOrEqual(44);
      if (i) expect(b.left).toBeCloseTo(buttons[i - 1].right + (width > 768 ? 10 : 0), 1);
    }
  }
  await tab.close();
});
