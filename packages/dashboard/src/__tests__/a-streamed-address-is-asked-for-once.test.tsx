// A card is asked for when the answer is whole, and once for an address however many messages carry it.
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Markdown } from '../components/Markdown';
import { request } from '../lib/api';

vi.mock('../lib/api', () => ({ request: vi.fn(() => Promise.resolve({ ok: false, error: 'none' })) }));
afterEach(cleanup);

it('asks nothing while the address is being written, then once', () => {
  const said = 'See https://docs.example.com/garden for more.';
  const { rerender } = render(<Markdown content="" streaming />);
  for (let n = 4; n < said.length; n += 4) rerender(<Markdown content={said.slice(0, n)} streaming />);
  expect(request).not.toHaveBeenCalled();
  rerender(<Markdown content={said} />);
  render(<><Markdown content={said} /><Markdown content={said} /></>);
  expect(vi.mocked(request).mock.calls).toEqual([[`/og-preview?url=${encodeURIComponent('https://docs.example.com/garden')}`]]);
});

it('asks for no address that stands in code', () => {
  vi.mocked(request).mockClear();
  render(<Markdown content={'````\n```\nhttps://example.com/in-code\n```\n````\n~~~\nhttps://example.com/too\n~~~'} />);
  expect(request).not.toHaveBeenCalled();
});
