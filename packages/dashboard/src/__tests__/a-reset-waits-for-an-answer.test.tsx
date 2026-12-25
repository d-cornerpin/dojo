import { expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('waits for an answer and gives the keyboard back to Reset on cancel', () => {
  vi.useFakeTimers();
  try {
    show();
    fireEvent.click(button('All sections'));
    const reset = button('Reset');
    reset.focus();
    fireEvent.click(reset);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByRole('dialog', { name: 'Reset conversation?' })).toBeTruthy();
    expect(document.activeElement).toBe(button('Cancel'));
    fireEvent.click(button('Cancel'));
    expect(stub.reset).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(reset);
  } finally { vi.useRealTimers(); }
});
