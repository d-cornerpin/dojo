// "Verify" for the Claude subscription: a request that did not get through is said, not swallowed.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => (path.endsWith('/status')
      ? { ok: true, data: { cliInstalled: true, version: '1.0' } } : { ok: false, error: 'The Dojo could not be reached.' })),
  });
});

import { AgentSdkSetup } from '../components/settings/PlatformTab';

it('shows the error of the request', async () => {
  render(<AgentSdkSetup />);
  fireEvent.click(await screen.findByRole('button', { name: 'Verify' }));
  await screen.findByText('The Dojo could not be reached.');
});
