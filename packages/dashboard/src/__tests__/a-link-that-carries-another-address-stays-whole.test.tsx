// An address inside an address is one link; the same address written twice links once.
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { InlineMarkdown } from '../components/InlineMarkdown';

const hrefs = (text: string) =>
  [...render(<InlineMarkdown text={text} />).container.querySelectorAll('a')].map((a) => a.getAttribute('href'));

describe('a link with a second address in it', () => {
  it('keeps the nested address in the link', () => {
    const url = 'https://archive.example.com/web/2024/https://example.org/page';
    expect(hrefs(`see ${url}`)).toEqual([url]);
  });

  it('links an address written twice once', () => {
    expect(hrefs('https://example.com/ahttps://example.com/a')).toEqual(['https://example.com/a']);
  });
});
