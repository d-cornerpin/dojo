// One form for a moment: the time today, with the day on another day, the year in another year; the hint has all of it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { When } from '../components/ui';

beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 7, 10, 15, 0) }); });
afterEach(() => { vi.useRealTimers(); });

it.each([
  [new Date(2026, 7, 10, 9, 30, 5), '9:30 AM'],
  [new Date(2026, 7, 9, 19, 0), 'Aug 9, 7:00 PM'],
  [new Date(2025, 11, 31, 8, 5), 'Dec 31, 2025, 8:05 AM'],
])('%s', (at, words) => {
  render(<When at={at.toISOString()} />);
  expect(screen.getByText(words).dataset.tip).toBe(at.toLocaleString());
});

it('says nothing for a moment nobody knows', () => {
  const { container } = render(<When at="soon" />);
  expect(container.textContent).toBe('');
  expect(container.querySelector('time')?.dataset.tip).toBe('');
});
