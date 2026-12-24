// The Google activity log is filtered by picking an agent by name; the server is asked by that agent's id.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', () => ({
  request: vi.fn(async () => ({ ok: true, data: [] })),
  getAgents: vi.fn(async () => ({ ok: true, data: [{ id: 'agent-0001', name: 'Test Agent' }] })),
}));

import { request } from '../lib/api';
import { GoogleActivityLog } from '../components/GoogleActivityLog';

describe('the activity log agent filter', () => {
  it('picking a name asks for that agent id', async () => {
    render(<GoogleActivityLog />);
    await screen.findByRole('option', { name: 'Test Agent' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by agent' }), { target: { value: 'agent-0001' } });
    await waitFor(() => expect(vi.mocked(request)).toHaveBeenLastCalledWith('/google/activity?limit=50&agent=agent-0001'));
  });
});
