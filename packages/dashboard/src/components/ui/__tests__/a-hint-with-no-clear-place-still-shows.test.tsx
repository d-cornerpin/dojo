// Where every place beside a control covers something, the hint takes the one that covers least.
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Tip } from '..';

it('takes the place that covers least', () => {
  const boxes: Record<string, [number, number, number, number]> = {
    Here: [400, 300, 40, 40], Below: [300, 345, 300, 60], Above: [300, 230, 300, 40], Beside: [0, 300, 1024, 40],
  };
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(...(boxes[this.textContent ?? ''] ?? [0, 0, 0, 0]));
  });
  render(<><Tip />{Object.keys(boxes).map((name) => <button key={name} data-tip={name === 'Here' ? 'What it does' : undefined}>{name}</button>)}</>);
  fireEvent(screen.getByText('Here'), new MouseEvent('pointerover', { bubbles: true }));
  const { visibility, top } = screen.getByRole('tooltip').style;
  expect(visibility).not.toBe('hidden');
  expect(top).toBe('262px');
  vi.restoreAllMocks();
});
