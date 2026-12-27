// Bold around code, a link with code, stars between numbers, addresses with brackets and code blocks inside code blocks.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Markdown } from '../components/Markdown';

afterEach(cleanup);
const draw = (text: string) => render(<Markdown content={text} />).container.firstElementChild!;
const all = (el: Element, tag: string) => [...el.querySelectorAll(tag)].map((e) => e.textContent);
const hrefs = (el: Element) => [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));

describe('a line with code in it', () => {
  it.each([
    ['**Run `npm ci` first.**', 'Run npm ci first.', ['npm ci']],
    ['**`config.yaml`**', 'config.yaml', ['config.yaml']],
  ])('is bold around the code: %s', (text, words, code) => {
    const said = draw(text);
    expect(said.textContent).toBe(words);
    expect(all(said, 'strong')).toEqual([words]);
    expect(all(said, 'strong code')).toEqual(code);
  });

  it('is a link with code in its words', () => {
    const said = draw('Read [the `README` file](https://example.com/readme) first.');
    expect(said.textContent).toBe('Read the README file first.');
    expect(all(said, 'a code')).toEqual(['README']);
    expect(hrefs(said)).toEqual(['https://example.com/readme']);
  });

  it('keeps the stars that stand in the code', () => {
    const said = draw('Use *args and `**kwargs`');
    expect(said.textContent).toBe('Use *args and **kwargs');
    expect(said.querySelector('strong, em')).toBeNull();
  });
});

it('keeps the stars of a sum, and takes none from the bold beside it', () => {
  expect(draw('2 * 3 * 4').textContent).toBe('2 * 3 * 4');
  const said = draw('Rates 2 * 3, **total 6**, *roughly*');
  expect(said.textContent).toBe('Rates 2 * 3, total 6, roughly');
  expect(all(said, 'em')).toEqual(['roughly']);
});

it('does not make a second link of an address that is the words of one', () => {
  expect(hrefs(draw('[https://example.com/a](https://example.com/b)'))).toEqual(['https://example.com/b']);
});

it('keeps a pair of brackets in an address, and leaves the sentence its own', () => {
  const url = 'https://example.com/wiki/Dojo_(disambiguation)';
  expect(hrefs(draw(url))).toEqual([url]);
  expect(hrefs(draw(`<${url}>`))).toEqual([url]);
  const said = draw(`[the same page](${url}) (see https://example.com/a).`);
  expect(hrefs(said)).toEqual([url, 'https://example.com/a']);
  expect(said.textContent).toBe('the same page (see https://example.com/a).');
  expect(hrefs(draw("[x](https://example.com/O'Reilly)"))).toEqual(["https://example.com/O'Reilly"]);
});

it('ends a bare address where code begins', () => {
  const said = draw('https://example.com/a`x`');
  expect(hrefs(said)).toEqual(['https://example.com/a']);
  expect(all(said, 'code')).toEqual(['x']);
});

it.each(['````', '~~~'])('draws one code block for %s around a ``` block', (fence) => {
  const inside = '# Setup\n```bash\nnpm ci\n```\nThen **npm start**';
  const said = draw(`${fence}markdown\n${inside}\n${fence}\nDone.`);
  expect(all(said, 'pre')).toEqual([inside]);
  expect(said.querySelector('strong, h3')).toBeNull();
  expect(said.textContent).toContain('Done.');
});
