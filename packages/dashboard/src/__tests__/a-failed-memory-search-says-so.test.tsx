// A memory search that fails says so and offers Retry, never "No matches".

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { MemorySearch } from '../components/MemorySearch';

describe('a failed memory search', () => {
  it('says so and searches again on Retry', async () => {
    vi.mocked(api.getEmbeddingStatus).mockResolvedValue({ ok: false, error: 'offline' } as never);
    vi.mocked(api.searchMemory).mockResolvedValue({ ok: false, error: 'offline' } as never);
    render(<MemorySearch agentId="a" onSelectResult={() => {}} />);
    fireEvent.change(screen.getByLabelText('Search memory'), { target: { value: 'boiler' } });

    expect((await screen.findByRole('alert')).textContent).toContain('Could not load search results: offline. Nothing was changed.');
    expect(screen.queryByText('No matches.')).toBeNull();

    vi.mocked(api.searchMemory).mockResolvedValue({ ok: true, data: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No matches.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
