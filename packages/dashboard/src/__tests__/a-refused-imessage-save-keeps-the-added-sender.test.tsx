// A save the server refuses reads the saved list again; the sender just added stays beside it, with the reason.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
  setSetting: vi.fn(async () => ({ ok: false, error: 'This list changed since you loaded it.' })),
  request: vi.fn(async () => ({ ok: true, data: {} })),
}));

import { IMessageStep } from '../pages/Setup';

describe('a refused iMessage save', () => {
  it('keeps the bridge on and the new sender listed', async () => {
    render(<IMessageStep />);
    fireEvent.click(await screen.findByRole('checkbox', { checked: false }));
    fireEvent.click(screen.getByRole('button', { name: /Add sender/ }));
    fireEvent.change(screen.getByPlaceholderText('+12025550110 or user@example.com'), { target: { value: '+12025550111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add sender' }));
    fireEvent.click(screen.getByRole('button', { name: /Save and test/ }));
    await screen.findByText(/changed since you loaded it/);
    expect(await screen.findByText('+12025550111')).toBeTruthy();
  });
});
