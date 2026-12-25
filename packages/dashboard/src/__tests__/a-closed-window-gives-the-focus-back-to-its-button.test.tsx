// A window whose first field takes the focus by itself still gives it back to the button that opened it.

import { it, expect, vi } from 'vitest';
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

it('focus is back on Add contact after Escape', () => {
  render(<ContactsPanel />);
  const opener = screen.getByRole('button', { name: 'Add contact' });
  opener.focus();
  fireEvent.click(opener);
  expect(document.activeElement).toBe(screen.getByLabelText('Display name *'));

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(document.activeElement).toBe(opener);
});
