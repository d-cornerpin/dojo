// The address a file link was written with may be gone by tomorrow; the file is still on this Dojo.
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { InlineMarkdown } from '../components/InlineMarkdown';

const links = (text: string) => [...render(<InlineMarkdown text={text} />).container.querySelectorAll('a')];
const OLD = 'https://old-words.example.com';

it('drops the old address of a file link, in both forms, and leaves the written words', () => {
  const found = links(`[Plan.docx](${OLD}/api/upload/download/ab-12) or ${OLD}/api/upload/download/ab-12?inline=1`);
  expect(found.map((a) => a.getAttribute('href'))).toEqual(['/api/upload/download/ab-12', '/api/upload/download/ab-12?inline=1']);
  expect(found[1].textContent).toBe(`${OLD}/api/upload/download/ab-12?inline=1`);
});

it.each([`${OLD}/share/ab-12`, `${OLD}/docs/api/upload/download/ab-12`, `${OLD}/api/upload/download/ab-12/more`])(
  'leaves every other address as it is: %s', (url) => {
    expect(links(url)[0].getAttribute('href')).toBe(url);
  });
