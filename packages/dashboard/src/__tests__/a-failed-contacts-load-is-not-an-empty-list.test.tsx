// Contacts that could not be read are not "no contacts yet": the panel says so and offers Retry.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', () => ({ listContactsApi: vi.fn(async () => ({ ok: false, error: 'box down' })) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }));

import * as api from '../lib/api';
import { ContactsPanel } from '../components/ContactsPanel';

describe('the contacts panel when the read fails', () => {
  it('shows the failure with Retry, never the empty text', async () => {
    render(<ContactsPanel />);
    await screen.findByText(/Could not load the contacts: box down/);
    expect(screen.queryByText(/No contacts yet/)).toBeNull();
    vi.mocked(api.listContactsApi).mockResolvedValue({ ok: true, data: { count: 0, total: 0, contacts: [] } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/No contacts yet/);
  });
});
