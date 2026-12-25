import { afterEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Tabs } from '../Choice';

afterEach(() => vi.restoreAllMocks());

it('reveals the addressed tab horizontally without moving the page or stealing focus', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(this.textContent === 'Update' ? 540 : 0, 0, this.getAttribute('role') === 'tab' ? 90 : 300, 44);
  });
  const options = [{ v: 'first', l: 'Dojo' }, { v: 'last', l: 'Update' }];
  const view = (value: string) => <Tabs value={value} options={options} onChange={() => {}} />;
  const { rerender } = render(view('first'));
  const row = screen.getByRole('tablist');
  const before = document.activeElement;
  rerender(view('last'));
  expect(row.scrollLeft).toBe(330);
  expect(document.activeElement).toBe(before);
});
