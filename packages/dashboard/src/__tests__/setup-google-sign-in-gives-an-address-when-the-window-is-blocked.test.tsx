// In setup, a Google sign-in whose window did not open leaves a link to go on with.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => (path === '/google/connect'
      ? { ok: true, data: { authUrl: 'https://sign-in.example.test/go' } }
      : { ok: true, data: { connected: false, email: null, accounts: [] } })),
  });
});

import { WorkspaceStep } from '../pages/Setup';

describe('the Google step of setup', () => {
  it('shows the sign-in address while it waits', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<WorkspaceStep />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    const link = await screen.findByRole('link', { name: 'continue here' });
    expect(link.getAttribute('href')).toBe('https://sign-in.example.test/go');
  });
});
