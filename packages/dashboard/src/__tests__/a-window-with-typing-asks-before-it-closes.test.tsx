// Escape, the close button and a click beside a window ask before they throw away what was typed in it.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => ({ ok: true, data: { contacts: [], total: 0 } }));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import { ContactsPanel } from '../components/ContactsPanel';

const open = () => {
  render(<ContactsPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
  return () => screen.queryByRole('dialog', { name: 'New contact' });
};
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
const beside = () => fireEvent.click(document.querySelector('.dialog')!);

describe('a window that was typed in', () => {
  it.each([
    ['Escape', escape],
    ['the close button', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['a click beside it', beside],
  ])('asks on %s, keeps the text on Cancel and closes on Throw away', (_, leave) => {
    const window_ = open();
    const name = screen.getByLabelText('Display name *') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Bea' } });

    leave();
    expect(window_()).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
    expect(screen.queryByText('Throw away what you typed?')).toBeNull();
    expect(name.value).toBe('Bea');
    expect(document.activeElement).toBe(name);

    leave();
    fireEvent.click(screen.getByRole('button', { name: 'Throw away' }));
    expect(window_()).toBeNull();
  });

  it('closes at once when nothing was typed, also on a click beside it', () => {
    const window_ = open();
    beside();
    expect(window_()).toBeNull();
  });
});
