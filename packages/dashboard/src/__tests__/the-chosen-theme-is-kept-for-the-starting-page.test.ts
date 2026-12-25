// The page shown while the Dojo starts cannot ask the server, so the browser keeps the chosen theme's colors.
import { beforeEach, describe, expect, it } from 'vitest';
import { THEME_PAINT_KEY } from '@dojo/shared';
import { showTheme } from '../lib/theme';

const sheet = document.createElement('style');
sheet.textContent = '[data-theme="daylight"] { --bg-a: #1d1813; --ink: #f4ebdc; color-scheme: dark; }';
document.head.append(sheet);

beforeEach(() => { localStorage.clear(); delete document.documentElement.dataset.theme; });

describe('the colors kept for the starting page', () => {
  it('are those of the theme worn', () => {
    showTheme('daylight');
    expect(localStorage.getItem(THEME_PAINT_KEY)).toBe('background:#1d1813;color:#f4ebdc;color-scheme:dark');
  });

  it('are none while nothing is chosen', () => {
    showTheme(null);
    expect(localStorage.getItem(THEME_PAINT_KEY)).toBeNull();
  });
});
