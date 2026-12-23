// The Vault's tabs carry plain names: "Summaries" and "Find and delete".
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { Memory } from '../pages/Memory';

describe('the Vault tabs', () => {
  it('are named Summaries and Find and delete', async () => {
    vi.mocked(api).getVaultStats.mockResolvedValue({ ok: true, data: { totalEntries: 0, byType: {} } } as never);
    render(<Memory />);
    expect(await screen.findByRole('tab', { name: 'Summaries' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Find and delete' })).toBeTruthy();
  });
});
