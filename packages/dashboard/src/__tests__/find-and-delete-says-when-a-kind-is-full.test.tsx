// Find and delete lists the newest of each kind up to a limit: a full kind says so, and a row names its agent.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const hit = (kind: string, i: number) => ({ kind, id: `${kind}-${i}`, agentId: 'id-7', agentName: 'Desk', title: null, preview: `gate code ${i}`, createdAt: null });
vi.mock('../lib/api', async () => ({
  ...await vi.importActual<Record<string, unknown>>('../lib/api'),
  request: async () => ({ ok: true, data: { query: 'gate code', limit: 50, hits: [...Array.from({ length: 50 }, (_, i) => hit('vault', i)), hit('task', 1)] } }),
}));

import { ForensicSearchPanel } from '../components/ForensicSearchPanel';

it('says "newest 50" on the full kind only', async () => {
  render(<ForensicSearchPanel />);
  fireEvent.change(screen.getByLabelText('Exact text'), { target: { value: 'gate code' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText('Vault (newest 50)')).toBeTruthy();
  expect(screen.getByText('Task (1)')).toBeTruthy();
  expect(screen.getByText('At least 51 matches for "gate code"')).toBeTruthy();
  expect(screen.getAllByText('Desk')).toHaveLength(51);
  expect(screen.queryByText(/id-7/)).toBeNull();
});
