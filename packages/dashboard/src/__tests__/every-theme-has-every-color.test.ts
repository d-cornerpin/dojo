// Each theme gives a value of its own to every palette name, so no color of one theme shows in another.
import { expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { THEMES } from '../lib/theme';

const sheet = document.head.appendChild(document.createElement('style'));
const file = path.join(import.meta.dirname, '../index.css');
sheet.textContent = (await postcss([tailwindcss({ content: [{ raw: 'flex' }] })]).process(fs.readFileSync(file, 'utf8'), { from: file })).css;

/** The names the browser finds for this theme alone, not those every theme shares. */
function ownNames(theme: string): Set<string> {
  const [el, other] = [theme, 'nosuch'].map((t) => { const e = document.createElement('span'); e.dataset.theme = t; return e; });
  const names = new Set<string>();
  for (const rule of sheet.sheet!.cssRules) {
    if (!(rule instanceof CSSStyleRule) || !rule.selectorText.includes('data-theme')) continue;
    if (el.matches(rule.selectorText) && !other.matches(rule.selectorText)) for (let i = 0; i < rule.style.length; i++) names.add(rule.style[i]);
  }
  return names;
}

it('gives every name a value in both themes', () => {
  const names = [...new Set([...ownNames('midnight'), ...ownNames('daylight')])].filter((n) => n.startsWith('--'));
  expect(names.length).toBeGreaterThan(30);
  for (const { id } of THEMES) {
    const own = ownNames(id);
    expect(names.filter((n) => !own.has(n)), id).toEqual([]);
  }
});
