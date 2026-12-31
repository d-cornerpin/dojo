// The sudo card: the switch's state IS the saved login named "mac"; the typed password goes
// only to the credentials store and never comes back into the card. Only the api doors are replaced.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  listCredentials: vi.fn(),
  createCredential: vi.fn(),
  updateCredentialApi: vi.fn(),
  deleteCredential: vi.fn(),
}));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { SudoCard } from '../SudoCard';

const login = (id: string, service_name: string) => ({
  id,
  service_name,
  description: null,
  created_by_agent_id: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  last_accessed_at: null,
  last_accessed_by_agent_id: null,
  access_count: 0,
});

beforeEach(() => {
  for (const fn of [api.listCredentials, api.createCredential, api.updateCredentialApi, api.deleteCredential]) fn.mockReset();
  api.createCredential.mockResolvedValue({ ok: true, data: { id: 'c1', service_name: 'mac', description: null, created_at: '2026-01-01T00:00:00.000Z' } });
  api.updateCredentialApi.mockResolvedValue({ ok: true, data: { id: 'c1', service_name: 'mac' } });
  api.deleteCredential.mockResolvedValue({ ok: true, data: { deleted: true } });
});

describe('the sudo card', () => {
  it('asks for the password only when the box is ticked, and saves it as the mac login', async () => {
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 0, credentials: [] } });
    const { container } = render(<SudoCard />);
    const box = (await screen.findByRole('switch', { name: 'Let your agent use sudo' })) as HTMLButtonElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(box);
    const input = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(api.createCredential).not.toHaveBeenCalled();
    expect(api.listCredentials).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: 'pw-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.createCredential).toHaveBeenCalledTimes(1));
    expect(api.createCredential).toHaveBeenCalledWith({
      service_name: 'mac',
      credentials: { password: 'pw-one' },
      description: 'The Mac password for sudo (set in Settings, Security)',
    });
  });

  it.each([[false, 1], [true, 0]])('warns above the field only on a page that is not secure, and still saves (secure: %s)', async (secure, lines) => {
    vi.stubGlobal('isSecureContext', secure);
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 0, credentials: [] } });
    render(<SudoCard />);
    const box = (await screen.findByRole('switch', { name: 'Let your agent use sudo' })) as HTMLButtonElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);
    expect(screen.queryAllByText(/crosses your network unprotected/)).toHaveLength(lines);
    fireEvent.change(screen.getByLabelText('Mac password'), { target: { value: 'pw-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.createCredential).toHaveBeenCalledTimes(1));
    vi.unstubAllGlobals();
  });

  it('reads an existing mac login as on, changes its password through the store, and deletes it when cleared', async () => {
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 1, credentials: [login('c1', 'mac')] } });
    const { container } = render(<SudoCard />);
    await screen.findByText('Saved');
    const box = (screen.getByRole('switch', { name: 'Let your agent use sudo' })) as HTMLButtonElement;
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(container.textContent).not.toContain('pw-one');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    fireEvent.change(container.querySelector('input[type="password"]') as HTMLInputElement, { target: { value: 'pw-two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateCredentialApi).toHaveBeenCalledWith('c1', { credentials: { password: 'pw-two' } }));
    // the box is only operable once the reload after the save has settled
    expect(box.getAttribute('aria-checked')).toBe('true');   // the tick stays while the list is read again
    await waitFor(() => { expect(api.listCredentials).toHaveBeenCalledTimes(2); expect(box.disabled).toBe(false); expect(box.getAttribute('aria-checked')).toBe('true'); });
    fireEvent.click(box);
    await waitFor(() => expect(api.deleteCredential).toHaveBeenCalledWith('c1'));
  });

  it('is off when a login exists under another name: the name decides, not the count', async () => {
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 1, credentials: [login('c9', 'github')] } });
    render(<SudoCard />);
    const box = (await screen.findByRole('switch', { name: 'Let your agent use sudo' })) as HTMLButtonElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.getAttribute('aria-checked')).toBe('false');
  });

  it('a failed list shows the warning and Retry, and offers no switch at all', async () => {
    api.listCredentials.mockResolvedValue({ ok: false, error: 'down' });
    render(<SudoCard />);
    await waitFor(() => expect(screen.getByText("Could not load your saved logins, so this can't be shown right now.")).toBeTruthy());
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(api.listCredentials).toHaveBeenCalledTimes(2));
  });

  it('keeps no trace of the typed password after a save, and ticks only when the reload shows the login', async () => {
    api.listCredentials.mockResolvedValueOnce({ ok: true, data: { count: 0, credentials: [] } });
    api.listCredentials.mockResolvedValue({ ok: true, data: { count: 1, credentials: [login('c1', 'mac')] } });
    const { container } = render(<SudoCard />);
    const box = (await screen.findByRole('switch', { name: 'Let your agent use sudo' })) as HTMLButtonElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(box);
    fireEvent.change(container.querySelector('input[type="password"]') as HTMLInputElement, { target: { value: 'pw-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(box.getAttribute('aria-checked')).toBe('true'));
    expect(container.textContent).not.toContain('pw-one');
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });
});
