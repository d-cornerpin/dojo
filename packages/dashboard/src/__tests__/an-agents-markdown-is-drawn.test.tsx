// Headings, lists, tables and quotes of a message are drawn, also while it streams in; ordinary words are left alone.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Markdown } from '../components/Markdown';
import { stripVoiceMarkers } from '@dojo/shared';

afterEach(cleanup);
const draw = (text: string, streaming = false) => render(<Markdown content={stripVoiceMarkers(text)} streaming={streaming} />).container.firstElementChild!;
const REPORT = `In short:

## Deliveries
- Linen
- Lamp
  - the smaller shade
- Towels

1. Book

Then wait.

2. Pay

| Train | Price |
|---|---|
| Express | $46 |
| Sea view | $52 |

> Opens at seven.
Shall I book?`;
const BLOCKS = 'h4, li, tr, blockquote';

it('draws headings, nested lists, a numbered list that goes on, tables and quotes', () => {
  const said = draw(REPORT);
  expect(said.querySelector('h4')?.textContent).toBe('Deliveries');
  expect([...said.querySelectorAll('ul ul li')].map((li) => li.textContent)).toEqual(['the smaller shade']);
  expect([...said.querySelectorAll('ol')].map((ol) => ol.start)).toEqual([1, 2]);
  expect([...said.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['Express', '$46', 'Sea view', '$52']);
  expect(said.querySelector('blockquote')?.textContent).toBe('Opens at seven.');
});

it('never shows a raw mark while the message streams in, and takes back nothing it drew', () => {
  let drawn = 0;
  for (let n = 1; n <= REPORT.length; n++) {
    const said = draw(REPORT.slice(0, n), true);
    expect(said.textContent, REPORT.slice(0, n)).not.toMatch(/[#|>]|--|^\s*(-|\d\.)|\n\s*(-|\d\.)/);
    const now = said.querySelectorAll(BLOCKS).length;
    expect(now).toBeGreaterThanOrEqual(drawn);
    drawn = now;
    cleanup();
  }
});

it('keeps a name under a message that ends in a blank line', () => {
  expect(draw('All done.\n- Kai \n').querySelector('ul')).toBeNull();
});

it('draws each number as it was said', () => {
  const said = draw('1. A\n2. B\n2. C\n4. D');
  expect([...said.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['A', 'B']);
  expect(said.textContent).toContain('2. C\n4. D');
  expect(draw('1. A\n1. B\n1. C').querySelectorAll('ol')).toHaveLength(1);
});

it('keeps an escaped bar in its cell, and a spaced rule is a rule', () => {
  expect([...draw('| a | b |\n|---|---|\n| x \\| y | z |').querySelectorAll('td')].map((td) => td.textContent)).toEqual(['x | y', 'z']);
  expect(draw('a\n* * *\nb').querySelectorAll('hr')).toHaveLength(1);
});

it('draws bold italics, a line break and an escaped sign, and leaves code as it is', () => {
  const said = draw('***Now*** and **both *of them***<br>for \\$5, 2 \\* 3, `a\\$b<br>`');
  expect(said.textContent).toBe('Now and both of themfor $5, 2 * 3, a\\$b<br>');
  expect([...said.querySelectorAll('strong em')].map((e) => e.textContent)).toEqual(['Now', 'of them']);
  expect(said.querySelectorAll('br')).toHaveLength(1);
  expect(draw('**a***b* c').innerHTML, 'italics may begin where bold ends').toMatch(/<strong[^>]*>a<\/strong><em[^>]*>b<\/em> c/);
  expect(draw('***Now***, *then*').textContent).toBe('Now, then');
});

describe('ordinary words', () => {
  it.each(['Yes - the 8:10 one', 'It is #1, in C# too', '#1 choice', 'ls | grep fare', '| a | b |', '2026. A good year.', '7. That is my answer.', '-5 degrees', 'one\ntwo\n\nthree', '5 > 3', '\\\\nas\\media', 'C:\\Users\\kai', 'All done.\n- Kai'])(
    'stay as they are: %s', (text) => {
      const said = draw(text);
      expect(said.textContent).toBe(text);
      expect(said.querySelector(`${BLOCKS}, em, hr`)).toBeNull();
    });
});
