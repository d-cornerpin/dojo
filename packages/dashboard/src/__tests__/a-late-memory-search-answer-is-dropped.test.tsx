// Only the newest search fills the list: a slow earlier answer cannot, and clearing the box stops the wait.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { MemorySearch } from '../components/MemorySearch';

describe('a late memory search answer', () => {
  it('is not shown after the box was cleared', async () => {
    vi.mocked(api.getEmbeddingStatus).mockResolvedValue({ ok: false, error: 'offline' } as never);
    let answer: (value: unknown) => void = () => {};
    vi.mocked(api.searchMemory).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    render(<MemorySearch agentId="a" onSelectResult={() => {}} />);
    const box = screen.getByLabelText('Search memory');

    fireEvent.change(box, { target: { value: 'boiler' } });
    await waitFor(() => expect(api.searchMemory).toHaveBeenCalled());
    fireEvent.change(box, { target: { value: '' } });
    await waitFor(() => expect(screen.queryByText('Search messages and summaries.')).not.toBeNull());
    await act(async () => { answer({ ok: true, data: [{ id: 'm1', type: 'message', snippet: 'old answer', timestamp: '', tokenCount: 1 }] }); });

    expect(screen.queryByText('old answer')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
