// The starting page dresses itself from what the browser kept; with nothing kept it looks as it always did.
import { describe, expect, it } from 'vitest';
import { THEME_PAINT_KEY } from '@dojo/shared';
import { startingAnswer } from '../starting-page.js';

/** The style the page's own script gives it in a browser holding `kept`. */
async function styleWith(kept: Record<string, string>): Promise<string> {
  const body = await startingAnswer(new Request('http://localhost:3001/', { headers: { accept: 'text/html' } })).text();
  const script = /<script>(.*?)<\/script>/s.exec(body)?.[1] ?? '';
  const style = { cssText: '' };
  new Function('document', 'localStorage', script)({ documentElement: { style } }, { getItem: (k: string) => kept[k] ?? null });
  return style.cssText;
}

describe('the starting page', () => {
  it('wears the chosen theme', async () => {
    const paint = 'background:#1d1813;color:#f4ebdc;color-scheme:dark';
    expect(await styleWith({ [THEME_PAINT_KEY]: paint })).toBe(paint);
  });

  it('keeps its own look before any choice', async () => {
    expect(await styleWith({})).toBe('');
  });
});
