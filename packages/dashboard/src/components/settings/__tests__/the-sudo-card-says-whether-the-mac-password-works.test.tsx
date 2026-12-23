// The card says "Works" only for a password the server tried, and keeps the field open with the reason for one it refused.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ listCredentials: vi.fn(), createCredential: vi.fn(), updateCredentialApi: vi.fn() }));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { SudoCard } from '../SudoCard';

const saved = { id: 'c1', service_name: 'mac' };

describe('the sudo card after a save', () => {
  it('shows the refusal with the field open, then Works once a password is taken', async () => {
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 1, credentials: [saved] } });
    api.updateCredentialApi.mockResolvedValueOnce({ ok: false, error: "That isn't this Mac's password." });
    api.updateCredentialApi.mockResolvedValue({ ok: true, data: { ...saved, works: true } });
    const { container } = render(<SudoCard />);
    await screen.findByText('Saved');
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    const field = (): HTMLInputElement => container.querySelector('input[type="password"]') as HTMLInputElement;
    const type = (value: string): void => {
      fireEvent.change(field(), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };
    type('pw-one');
    await screen.findByText("That isn't this Mac's password.");
    expect(field()).toBeTruthy();
    expect(screen.queryByText('Works')).toBeNull();
    type('pw-two');
    await screen.findByText('Works');
    await waitFor(() => expect(field()).toBeNull());
  });

  it('says in one line, in place of Saved, that this Mac cannot check the password', async () => {
    const line = "Saved. This Mac can't check it, because sudo uses Touch ID here.";
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 1, credentials: [saved] } });
    api.updateCredentialApi.mockResolvedValue({ ok: true, data: { ...saved, unchecked: line } });
    const { container } = render(<SudoCard />);
    await screen.findByText('Saved');
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    fireEvent.change(container.querySelector('input[type="password"]') as HTMLInputElement, { target: { value: 'pw-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(line);
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.queryByText('Works')).toBeNull();
  });
});
